/**
 * The image memory budget the sdk derives from the device, what `mountApp`
 * does with it, and memory pressure reaching the renderer's `trimMemory`.
 */
import * as v from 'vitest';
import type {
  SceneMemoryInfo,
  SceneRenderer,
} from '@solid-multiplatform/renderer/contracts';
import './setup.js';
import { mountApp } from '../src/host.js';
import { getRenderer, setRendererFactory } from '../src/core/lightningInit.js';
import { imageMemoryBudget, trimImageMemory } from '../src/sdk/images.js';
import { installServices } from '../src/sdk/registry.js';
import type { DeviceMemoryInfo, MemoryPort } from '../src/sdk/device.js';

const MiB = 2 ** 20;

v.describe('imageMemoryBudget', () => {
  v.it(
    'takes 30 % of the app limit, 20 % on a low-memory device, from 48 MiB',
    () => {
      v.expect(imageMemoryBudget({ appLimitMb: 256, lowMemory: false })).toBe(
        Math.round(0.3 * 256 * MiB),
      );
      v.expect(imageMemoryBudget({ appLimitMb: 100, lowMemory: true })).toBe(
        48 * MiB,
      );
      v.expect(imageMemoryBudget({ appLimitMb: 4096, lowMemory: false })).toBe(
        512 * MiB,
      );
    },
  );

  v.it(
    'takes 48 MiB a GiB of device memory, from 64 to 512 MiB, 3/4 when low',
    () => {
      v.expect(imageMemoryBudget({ deviceMemoryGb: 2, lowMemory: true })).toBe(
        72 * MiB,
      );
      v.expect(imageMemoryBudget({ deviceMemoryGb: 8, lowMemory: false })).toBe(
        384 * MiB,
      );
      v.expect(
        imageMemoryBudget({ deviceMemoryGb: 0.5, lowMemory: true }),
      ).toBe(48 * MiB);
      v.expect(
        imageMemoryBudget({ deviceMemoryGb: 16, lowMemory: false }),
      ).toBe(512 * MiB);
    },
  );

  v.it('prefers the app limit, and says nothing without either', () => {
    v.expect(
      imageMemoryBudget({
        appLimitMb: 200,
        deviceMemoryGb: 8,
        lowMemory: false,
      }),
    ).toBe(Math.round(0.3 * 200 * MiB));
    v.expect(imageMemoryBudget({ lowMemory: false })).toBeUndefined();
  });

  v.it("reads the host's memory service by default", () => {
    const uninstall = installServices({
      memory: { get: () => ({ deviceMemoryGb: 4, lowMemory: false }) },
    });
    try {
      v.expect(imageMemoryBudget()).toBe(192 * MiB);
    } finally {
      uninstall();
    }
  });
});

type Fake = SceneRenderer & {
  setImageMemoryBudget?: (bytes: number) => void;
  memoryInfo?: () => SceneMemoryInfo;
  trimMemory?: (level: 'moderate' | 'critical') => void;
};

/**
 * mountApp on the test renderer given the image members, with `memory` as
 * the host's memory service.
 */
function mount(memory: MemoryPort, rendererOptions?: object) {
  const shared = getRenderer() as unknown as Fake;
  const budgets: number[] = [];
  const trims: string[] = [];
  shared.setImageMemoryBudget = (bytes) => budgets.push(bytes);
  shared.memoryInfo = () => ({
    memUsed: 0,
    criticalThreshold: 200e6,
    targetThreshold: 160e6,
    renderableMemUsed: 0,
  });
  shared.trimMemory = (level) => trims.push(level);
  const uninstall = installServices({ memory });
  const restore = () => {
    uninstall();
    delete shared.setImageMemoryBudget;
    delete shared.memoryInfo;
    delete shared.trimMemory;
  };
  setRendererFactory(() => shared);
  let dispose: () => void;
  try {
    dispose = mountApp(
      () => null as never,
      {},
      rendererOptions === undefined
        ? {}
        : { renderer: rendererOptions as never },
    );
  } catch (error) {
    restore();
    throw error;
  } finally {
    setRendererFactory(undefined);
  }
  return {
    budgets,
    trims,
    dispose() {
      dispose();
      restore();
    },
  };
}

/** A memory service whose pressure events the test raises. */
function memoryService(info: DeviceMemoryInfo & { appLimitMb?: number }) {
  const listeners = new Set<(level: 'moderate' | 'critical') => void>();
  const port: MemoryPort = {
    get: () => info,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const press = (level: 'moderate' | 'critical') => {
    for (const listener of listeners) listener(level);
  };
  return { port, listeners, press };
}

v.describe('mountApp and image memory', () => {
  v.it('sets the device budget once, never above the renderer’s', () => {
    const low = memoryService({ deviceMemoryGb: 2, lowMemory: true });
    const app = mount(low.port);
    try {
      v.expect(app.budgets).toEqual([72 * MiB]);
    } finally {
      app.dispose();
    }
    const big = memoryService({ deviceMemoryGb: 8, lowMemory: false });
    const second = mount(big.port);
    try {
      // 384 MiB is above the renderer's 200 MB: the renderer's stays.
      v.expect(second.budgets).toEqual([200e6]);
    } finally {
      second.dispose();
    }
  });

  v.it('leaves a budget the app chose (textureMemory) alone', () => {
    const low = memoryService({ deviceMemoryGb: 2, lowMemory: true });
    const app = mount(low.port, {
      textureMemory: { criticalThreshold: 300e6 },
    });
    try {
      v.expect(app.budgets).toEqual([]);
    } finally {
      app.dispose();
    }
    // Other textureMemory fields choose no budget: the device's applies.
    const other = mount(low.port, {
      textureMemory: { doNotExceedCriticalThreshold: true },
    });
    try {
      v.expect(other.budgets).toEqual([72 * MiB]);
    } finally {
      other.dispose();
    }
  });

  v.it(
    'trims image memory on the system’s memory pressure while mounted',
    () => {
      const service = memoryService({ deviceMemoryGb: 4, lowMemory: false });
      const app = mount(service.port);
      try {
        v.expect(service.listeners.size).toBe(1);
        service.press('critical');
        v.expect(app.trims).toEqual(['critical']);
        service.press('moderate');
        v.expect(app.trims).toEqual(['critical', 'moderate']);
      } finally {
        app.dispose();
      }
      v.expect(service.listeners.size, 'unsubscribed at dispose').toBe(0);
    },
  );

  v.it(
    'never loads the memory service on a backend without the image members',
    () => {
      let built = 0;
      const uninstall = installServices({
        memory: () => {
          built++;
          return { get: () => ({ deviceMemoryGb: 2, lowMemory: true }) };
        },
      });
      const shared = getRenderer();
      setRendererFactory(() => shared);
      let dispose: (() => void) | undefined;
      try {
        dispose = mountApp(() => null as never);
        v.expect(built).toBe(0);
      } finally {
        setRendererFactory(undefined);
        dispose?.();
        uninstall();
      }
    },
  );

  v.it('trimImageMemory does nothing on a backend without trimMemory', () => {
    v.expect(
      (getRenderer() as unknown as Fake).trimMemory,
      'the DOM test backend',
    ).toBeUndefined();
    v.expect(() => trimImageMemory('critical')).not.toThrow();
  });
});
