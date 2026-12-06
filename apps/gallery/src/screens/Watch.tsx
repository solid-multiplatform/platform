/**
 * Watch: a studio session on video. One `<Video>` for every target: the host
 * puts a surface under the scene, the target's engine fills it, and the
 * controls here are ordinary scene nodes.
 */
import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import { useHost } from '@solid-multiplatform/platform/app';
import { Column, Row } from '@solid-multiplatform/platform/primitives';
import type {
  Player,
  PlayerSnapshot,
} from '@solid-multiplatform/video/contract';
import { Video } from '@solid-multiplatform/video/scene';
import type { UiFamily } from '../family';
import { C, R, S, T, formatTime } from '../theme';

function Action(props: {
  label: string;
  width?: number;
  primary?: boolean;
  autofocus?: boolean;
  disabled?: boolean;
  onPress(): void;
}): JSX.Element {
  return (
    <view
      width={props.width ?? 132}
      height={44}
      borderRadius={R.pill}
      color={props.primary ? C.accent : 0x00000000}
      border={{ width: 1, color: props.primary ? C.accent : C.line }}
      display="flex"
      alignItems="center"
      justifyContent="center"
      role="button"
      ariaLabel={props.label}
      ariaDisabled={props.disabled}
      alpha={props.disabled ? 0.6 : 1}
      autofocus={props.autofocus}
      onEnter={() => props.onPress()}
      onMouseClick={() => props.onPress()}
      cursorStyle="pointer"
      style={{ $focus: { border: { width: 2, color: C.text } } }}
    >
      <text fontSize={T.label} color={props.primary ? C.onAccent : C.text}>
        {props.label}
      </text>
    </view>
  );
}

export function Watch(props: {
  family: UiFamily;
  width: number;
  height: number;
  topNav?: JSX.Element;
}): JSX.Element {
  const { target } = useHost();
  const source =
    target === 'android' || target === 'android-tv'
      ? 'asset:///app/media/session.webm'
      : './media/session.webm';
  const tv = () => props.family === 'tv';
  const mobile = () => props.family === 'mobile';
  const pad = () => (tv() ? S(10) : mobile() ? S(5) : S(6));
  const content = () => Math.min(tv() ? 1100 : 760, props.width - 2 * pad());
  const videoHeight = () => Math.round((content() * 9) / 16);
  const playWidth = () => Math.min(132, content() / 2 - S(3));
  const pipWidth = () => Math.min(176, content() - playWidth() - S(3));
  const inlineClock = () => content() >= 132 + 176 + 140 + 2 * S(3);

  const [player, setPlayer] = createSignal<Player>();
  const [snapshot, setSnapshot] = createSignal<PlayerSnapshot>();
  const [failure, setFailure] = createSignal<string>();

  const playing = () =>
    snapshot()?.state === 'playing' || snapshot()?.state === 'buffering';
  const ready = () =>
    playing() ||
    snapshot()?.state === 'paused' ||
    snapshot()?.state === 'ended';
  // Whole seconds: the scene draws when the clock's text changes, not on
  // every report of the engine.
  const second = createMemo(() => Math.floor(snapshot()?.position ?? 0));
  const duration = () => snapshot()?.duration ?? 0;
  const progress = () => (duration() > 0 ? second() / duration() : 0);
  const clock = () => (
    <view width={140} height={44} display="flex" alignItems="center">
      <text fontSize={T.label} color={C.muted}>
        {`${formatTime(second())} / ${formatTime(duration())}`}
      </text>
    </view>
  );

  const run = (action: (player: Player) => Promise<void>) => {
    const current = player();
    if (!current) return;
    setFailure(undefined);
    action(current).catch((error: Error) => setFailure(error.message));
  };

  return (
    <view width={props.width} height={props.height} clipping>
      <Column
        width={props.width}
        height={props.height}
        gap={S(5)}
        scroll={tv() ? 'auto' : 'touch'}
        padding={[0, pad()]}
      >
        {props.topNav}
        <view
          width={content()}
          height={tv() ? 120 : 84}
          display="flex"
          flexDirection="column"
          gap={S(1)}
          justifyContent="flexEnd"
        >
          <text fontSize={tv() ? T.display : T.title} color={C.text}>
            Watch
          </text>
          <text fontSize={tv() ? T.body : T.caption} color={C.muted}>
            A studio session, under the scene and seen through it
          </text>
        </view>

        <Video
          src={source}
          width={content()}
          height={videoHeight()}
          borderRadius={R.large}
          mediaSession={{ title: 'Studio session', artist: 'Sona' }}
          onPlayer={(current) => {
            setPlayer(current);
            if (current.capabilities.backgroundAudio)
              run((player) => player.setBackgroundAudio(true));
          }}
          onSnapshot={setSnapshot}
          onError={(error) =>
            setFailure(
              (error as Error).name === 'CapabilityError'
                ? 'Video is not available on this device yet.'
                : (error as Error).message,
            )
          }
        >
          <Show when={snapshot()?.pip}>
            <view
              width={content()}
              height={videoHeight()}
              borderRadius={R.large}
              color={C.surface}
              display="flex"
              alignItems="center"
              justifyContent="center"
            >
              <text fontSize={T.body} color={C.muted}>
                Playing in picture-in-picture
              </text>
            </view>
          </Show>
        </Video>

        <view width={content()} height={4} borderRadius={2} color={C.line}>
          <view
            width={Math.round(content() * progress())}
            height={4}
            borderRadius={2}
            color={C.accent}
          />
        </view>

        <Row width={content()} height={44} gap={S(3)} scroll="none">
          <Action
            label={playing() ? 'Pause' : 'Play'}
            width={playWidth()}
            primary
            autofocus={tv()}
            disabled={!ready()}
            onPress={() =>
              run((current) => (playing() ? current.pause() : current.play()))
            }
          />
          <Show when={player()?.capabilities.pip}>
            <Action
              label={
                snapshot()?.pip ? 'Back to the page' : 'Picture in picture'
              }
              width={pipWidth()}
              disabled={!ready()}
              onPress={() =>
                run((current) =>
                  current.snapshot.pip ? current.exitPip() : current.enterPip(),
                )
              }
            />
          </Show>
          <Show when={inlineClock()}>{clock()}</Show>
        </Row>
        <Show when={!inlineClock()}>{clock()}</Show>

        <Show when={failure()}>
          <text fontSize={T.label} color={C.accent} width={content()}>
            {failure()}
          </text>
        </Show>
      </Column>
    </view>
  );
}
