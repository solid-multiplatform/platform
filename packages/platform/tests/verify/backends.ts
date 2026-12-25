/**
 * The backends the corpus runs on in Chromium (tests/webgl/verify). Mount an
 * entry with mountEntry (corpus/index.ts) once the backend is the scene's:
 *
 * - DOM (jsdom, unit tests): tests/setup.ts made the renderer.
 * - WebGL: tests/webgl/setup.ts made the renderer.
 * - Canvas: startCanvas(), as fixture-canvas does.
 * - Roku (the SceneGraph fake): startRokuLikeProduction().
 *
 * Browser only: the Roku SDK this imports does not load in jsdom.
 *
 * rokuLikeProduction() is THE production Roku construction for tests: the
 * roku track updates this one function when it replaces the host (roku-u04),
 * so every verify test follows.
 */
import {
  Config,
  createRenderer,
  setRendererFactory,
} from '@solid-multiplatform/platform';
import { createElement } from '@roku-sdk/solid';
import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain as CanvasRendererMain,
} from '@solid-multiplatform/renderer/canvas';
import * as canvasShaders from '@solid-multiplatform/renderer/canvas/shaders';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { createRokuMotionHost } from '../../hosts/roku/native-motion.ts';
import { defaultFontSettings } from '../../src/core/config.ts';
import { setCapabilities } from '../../src/sdk/capabilities.ts';

/**
 * The renderer a Roku app runs on, built as hosts/roku/anchor.tsx builds it:
 * the SceneGraph backend with the production native-motion host.
 */
export function rokuLikeProduction(settings: object = {}): SceneGraphRenderer {
  return new SceneGraphRenderer(
    settings,
    createElement('group'),
    createRokuMotionHost(),
  );
}

/**
 * Makes the scene a Roku app's: `rokuLikeProduction()` as its renderer and
 * the Roku target's capabilities, which pick the framework's motion defaults.
 */
export function startRokuLikeProduction(): {
  scene: SceneGraphRenderer;
  stop(): void;
} {
  // As the test setups do: tests assert overflow through tests/verify/overflow.ts.
  Config.overflowAudit = false;
  setCapabilities('roku');
  const scene = rokuLikeProduction();
  setRendererFactory(() => scene);
  createRenderer();
  return {
    scene,
    stop() {
      scene.destroy();
      setRendererFactory(undefined);
    },
  };
}

/**
 * Makes the Canvas 2D backend the scene's renderer, 1920x1080, as
 * fixture-canvas does, with the shader types the Canvas host registers
 * (src/hosts/canvas.ts) so themed surfaces draw as in an app.
 */
export function startCanvas(): void {
  Config.overflowAudit = false;
  const root = document.createElement('div');
  root.id = 'app';
  document.body.appendChild(root);
  // As canvasHost (src/hosts/canvas.ts) starts it: the engine's system face
  // unless a family was chosen, and the Canvas 2D renderer.
  if (Config.fontSettings === defaultFontSettings)
    Config.fontSettings = { ...defaultFontSettings, fontFamily: 'sans-serif' };
  setRendererFactory(
    (_settings, surface) =>
      new CanvasRendererMain(
        {
          appWidth: 1920,
          appHeight: 1080,
          numImageWorkers: 0,
          renderEngine: CanvasRenderer,
          fontEngines: [CanvasTextRenderer],
        },
        surface as HTMLElement,
      ) as never,
  );
  const scene = createRenderer(undefined, root)
    .renderer as unknown as CanvasRendererMain;
  const manager = scene.stage.shManager;
  manager.registerShaderType('rounded', canvasShaders.Rounded);
  manager.registerShaderType('shadow', canvasShaders.Shadow);
  manager.registerShaderType(
    'roundedWithBorder',
    canvasShaders.RoundedWithBorder,
  );
  manager.registerShaderType(
    'roundedWithShadow',
    canvasShaders.RoundedWithShadow,
  );
  manager.registerShaderType(
    'roundedWithBorderWithShadow',
    canvasShaders.RoundedWithBorderAndShadow,
  );
  manager.registerShaderType('radialGradient', canvasShaders.RadialGradient);
  manager.registerShaderType('linearGradient', canvasShaders.LinearGradient);
}
