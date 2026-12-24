// The Roku host's Task bridge (hosts/roku/worker-task.ts): one WorkerTask
// node per request under the host's root, settled once by its response, its
// deadline or a cancel. Whichever comes first, the node is stopped and
// removed and no timer is left.
import * as v from 'vitest';
import { vi } from 'vitest';
import {
  postRokuTask,
  RokuTaskResponseError,
  setTaskRoot,
} from '../../hosts/roku/worker-task.js';

type Node = {
  type: string;
  props: Record<string, any>;
  children: Node[];
  parent?: Node;
};

const root = (): Node => ({ type: 'Group', props: {}, children: [] });
const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: Error) => ({ error: error.message, type: error.constructor }),
  );

v.beforeEach(() => {
  vi.useFakeTimers();
});
v.afterEach(() => {
  setTaskRoot(undefined);
  vi.useRealTimers();
});

v.describe('postRokuTask', () => {
  v.it('runs one WorkerTask and resolves with its result', async () => {
    const scene = root();
    setTaskRoot(scene);
    const handle = postRokuTask(
      { op: 'media-capabilities' },
      { timeoutMs: 2500 },
    );
    const [task] = scene.children as [Node];
    v.expect(task.type).toBe('WorkerTask');
    v.expect(task.props.request).toEqual({ op: 'media-capabilities' });
    v.expect(task.props.control).toBe('RUN');
    v.expect(vi.getTimerCount()).toBe(1);
    task.props.onResponse({ ok: true, error: '', result: { hevc: true } });
    v.expect(await handle.result).toEqual({ hevc: true });
    v.expect(task.props.control).toBe('STOP');
    v.expect(scene.children).toEqual([]);
    v.expect(vi.getTimerCount()).toBe(0);
  });

  v.it("rejects with the worker's error", async () => {
    const scene = root();
    setTaskRoot(scene);
    const handle = postRokuTask({ op: 'caption-mode' });
    (scene.children[0] as Node).props.onResponse({
      ok: false,
      error: 'unknown op: "x"',
      result: null,
    });
    const result = await outcome(handle.result);
    v.expect(result).toEqual({
      error: 'unknown op: "x"',
      type: RokuTaskResponseError,
    });
    v.expect(scene.children).toEqual([]);
    v.expect(vi.getTimerCount()).toBe(0);
  });

  v.it('rejects a response without ok', async () => {
    const scene = root();
    setTaskRoot(scene);
    const handle = postRokuTask({ op: 'caption-mode' });
    (scene.children[0] as Node).props.onResponse({ result: 1 });
    v.expect(await outcome(handle.result)).toMatchObject({
      error: 'WorkerTask failed',
    });
    v.expect(scene.children).toEqual([]);
  });

  v.it('rejects at its deadline and drops a later response', async () => {
    const scene = root();
    setTaskRoot(scene);
    const handle = postRokuTask(
      { op: 'media-capabilities' },
      { timeoutMs: 2500 },
    );
    const task = scene.children[0] as Node;
    const settled = outcome(handle.result);
    await vi.advanceTimersByTimeAsync(2499);
    v.expect(scene.children).toEqual([task]);
    await vi.advanceTimersByTimeAsync(1);
    v.expect(await settled).toMatchObject({
      error: 'WorkerTask timed out after 2500ms',
    });
    v.expect(task.props.control).toBe('STOP');
    v.expect(scene.children).toEqual([]);
    v.expect(vi.getTimerCount()).toBe(0);
    task.props.onResponse({ ok: true, error: '', result: {} });
    v.expect(await settled).toMatchObject({
      error: 'WorkerTask timed out after 2500ms',
    });
  });

  v.it('rejects on cancel and leaves nothing', async () => {
    const scene = root();
    setTaskRoot(scene);
    const handle = postRokuTask({ op: 'caption-mode' });
    handle.cancel();
    v.expect(await outcome(handle.result)).toMatchObject({
      error: 'WorkerTask cancelled',
    });
    v.expect(scene.children).toEqual([]);
    v.expect(vi.getTimerCount()).toBe(0);
  });

  v.it('rejects at once without a root', async () => {
    const handle = postRokuTask({ op: 'media-capabilities' });
    v.expect(await outcome(handle.result)).toMatchObject({
      error: 'WorkerTask: no SceneGraph root',
    });
    v.expect(vi.getTimerCount()).toBe(0);
  });
});
