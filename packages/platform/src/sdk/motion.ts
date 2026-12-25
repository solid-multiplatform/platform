import { getRenderer } from '../core/lightningInit.js';
import { chooseMotionDefaults } from '../core/motionDefaults.js';
import { useCapabilities } from './capabilities.js';

export {
  motion,
  setMotion,
  SPRINGS,
  type MotionFamily,
  type MotionOverrides,
  type MotionRole,
  type MotionSpec,
  type MotionTokens,
} from '../core/motion/tokens.js';

/** Pick a screen transition for the active target and its renderer. */
export function motionDefaults() {
  return chooseMotionDefaults(
    useCapabilities(),
    getRenderer()?.capabilities?.compositorProps ?? [],
  );
}
