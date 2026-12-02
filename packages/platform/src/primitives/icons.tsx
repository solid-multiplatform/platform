import { useContext, type JSX } from 'solid-js';
import { AppScope } from '../app/context.js';
import { iconUrl, type FrameworkIcon } from '../sdk/icons.js';

export interface IconImageProps {
  /**
   * One of the framework's icons, or the file name (without `.png`) of one
   * the app ships in its own `assets/icons/png`.
   */
  name: FrameworkIcon | (string & {});
  /** Width and height, in scene units. */
  size: number;
  /** Tints the artwork, which is white. Defaults to white. */
  color?: number;
  x?: number;
  y?: number;
}

/**
 * A raster icon the build staged: the framework's set and the app's own,
 * drawn as an image so that every backend can show it. The artwork is white
 * and the node's colour tints it, so one file serves every theme.
 *
 * Where the files are comes from the app's settings (`icons`), which the
 * generated entry of each target fills in.
 */
export function IconImage(props: IconImageProps): JSX.Element {
  const base = useContext(AppScope)?.icons;
  return (
    <view
      x={props.x}
      y={props.y}
      width={props.size}
      height={props.size}
      src={iconUrl(base, props.name)}
      color={props.color ?? 0xffffffff}
    />
  );
}

/** An × for closing a panel. */
export function CloseIcon(props: { size: number; color: number }): JSX.Element {
  return <IconImage name="close" size={props.size} color={props.color} />;
}

/** A chevron. `direction` is the way it points; down by default. */
export function ChevronIcon(props: {
  size: number;
  color: number;
  direction?: 'left' | 'right' | 'down';
}): JSX.Element {
  return (
    <IconImage
      name={`chevron-${props.direction ?? 'down'}`}
      size={props.size}
      color={props.color}
    />
  );
}
