/**
 * The art's URLs on this screen: data/art.ts's `artUrl` with the media base
 * the build staged and the device pixels a design unit covers here. A
 * separate module from data/art.ts, which stays free of imports so the media
 * generator can run it in Node.
 */
import {
  useDesignSize,
  useMediaBase,
  useViewport,
} from '@solid-multiplatform/platform/app';
import { artUrl, densityOf } from './art';

export interface Art {
  /** Where the build staged assets/media for this target. */
  base: string;
  /** Device pixels per design unit. Reactive. */
  density(): number;
  /** The URL of picture `id` for a box `displayWidth` design units wide. Reactive. */
  url(id: string, displayWidth: number): string;
}

export function useArt(): Art {
  const base = useMediaBase();
  const design = useDesignSize();
  const density = () => densityOf(useViewport(), design);
  return {
    base,
    density,
    url: (id, displayWidth) =>
      artUrl(id, displayWidth, { base, density: density() }),
  };
}
