import { createContext, type Accessor } from 'solid-js';

/**
 * Whether the screen this is in is on its way out: `ScreenStack` provides it
 * to the screens it mounts. What a screen draws outside itself (a `Modal`)
 * goes when its screen starts to leave, not when it is unmounted.
 */
export const ScreenLeaving = createContext<Accessor<boolean>>(() => false);
