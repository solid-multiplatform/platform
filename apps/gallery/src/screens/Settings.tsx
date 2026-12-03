import { createSignal, type JSX } from 'solid-js';
import { useViewport } from '@solid-multiplatform/platform/app';
import {
  Alert,
  Checkbox,
  Column,
  Drawer,
  Markdown,
  Modal,
  Popover,
  RadioGroup,
  Sheet,
} from '@solid-multiplatform/platform/primitives';
import type { UiFamily } from '../family';
import { C, R, S, T } from '../theme';
import { GhostButton } from './Library';

const ABOUT = `## Sona\n\nA gallery built on Solid Multiplatform. One scene, three shells: a phone app, a ten-foot TV app and a desktop app.\n\n- Every primitive appears in a real flow\n- Covers and icons are drawn from data\n- The performance lab measures the frame budget where it runs`;

/** A scene-drawn switch, for binary settings that are not checkboxes. */
function Toggle(props: {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
  width?: number;
  height?: number;
}): JSX.Element {
  const [focused, setFocused] = createSignal(false);
  const width = () => props.width ?? 300;
  const height = () => props.height ?? 44;
  const trackWidth = 44;
  const trackHeight = 26;
  const knob = 20;
  return (
    <view
      width={width()}
      height={height()}
      color={focused() ? C.raised : 0x00000000}
      borderRadius={R.small}
      role="switch"
      ariaLabel={props.label}
      ariaChecked={props.checked}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onEnter={() => props.onChange(!props.checked)}
      onMouseClick={() => props.onChange(!props.checked)}
      cursorStyle="pointer"
    >
      <view
        x={8}
        y={(height() - trackHeight) / 2}
        width={trackWidth}
        height={trackHeight}
        borderRadius={trackHeight / 2}
        color={props.checked ? C.accent : C.line}
      >
        <view
          x={props.checked ? trackWidth - knob - 3 : 3}
          y={(trackHeight - knob) / 2}
          width={knob}
          height={knob}
          borderRadius={knob / 2}
          color={C.onAccent}
        />
      </view>
      <text
        x={8 + trackWidth + 12}
        y={(height() - T.label) / 2}
        width={width() - trackWidth - 28}
        contain="width"
        fontSize={T.label}
        color={C.text}
      >
        {props.label}
      </text>
    </view>
  );
}

export function Settings(props: {
  family: UiFamily;
  width: number;
  height: number;
  x?: number;
  topNav?: JSX.Element;
}): JSX.Element {
  const tv = () => props.family === 'tv';
  const mobile = () => props.family === 'mobile';
  const viewport = useViewport;
  const pad = () => (tv() ? S(10) : mobile() ? S(5) : S(6));
  const width = () => props.width;
  const content = () => Math.min(tv() ? 900 : 640, width() - 2 * pad());

  const [theme, setTheme] = createSignal<'system' | 'dark' | 'light'>('dark');
  const [quality, setQuality] = createSignal<'auto' | 'high' | 'saver'>('auto');
  const [crossfade, setCrossfade] = createSignal(true);
  const [about, setAbout] = createSignal(false);
  const [advanced, setAdvanced] = createSignal(false);
  const [info, setInfo] = createSignal(false);
  const [reset, setReset] = createSignal(false);
  const aboutWidth = () =>
    Math.max(
      0,
      viewport().width -
        viewport().insets.safeArea.left -
        viewport().insets.safeArea.right -
        48,
    );
  const aboutSheetHeight = () => Math.min(640, viewport().height * 0.8);
  const aboutDialogWidth = () => Math.min(520, viewport().width - 48);
  const aboutDialogContentWidth = () => aboutDialogWidth() - 2 * S(6);
  const aboutBody = (width: number): JSX.Element => (
    <>
      <Markdown source={ABOUT} width={width} fontSize={T.body} color={C.text} />
      <view
        width={width}
        display="flex"
        flexDirection="row"
        justifyContent="flexEnd"
      >
        <GhostButton label="Close" onPress={() => setAbout(false)} />
      </view>
    </>
  );

  const section = (title: string, node: JSX.Element) => (
    <view
      display="flex"
      flexDirection="column"
      gap={S(3)}
      width={content()}
      color={C.surface}
      borderRadius={R.medium}
      padding={S(5)}
    >
      <text fontSize={T.caption} color={C.muted} letterSpacing={0.8}>
        {title.toUpperCase()}
      </text>
      {node}
    </view>
  );

  return (
    <view width={width()} height={props.height} clipping>
      <Column
        width={width()}
        height={props.height}
        gap={S(6)}
        scroll={tv() ? 'auto' : 'touch'}
        selected={0}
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
            Settings
          </text>
          <text fontSize={tv() ? T.body : T.caption} color={C.muted}>
            Dialogs, drawers and popovers in their real places
          </text>
        </view>

        {section(
          'Appearance',
          <RadioGroup
            value={theme()}
            options={[
              { value: 'system', label: 'Follow the system' },
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
            ]}
            onChange={setTheme}
            rowHeight={tv() ? 60 : 44}
            width={content() - S(10)}
          />,
        )}

        {section(
          'Playback',
          <view display="flex" flexDirection="column" gap={S(3)}>
            <Toggle
              label="Crossfade between tracks"
              checked={crossfade()}
              onChange={setCrossfade}
              height={tv() ? 60 : 44}
              width={content() - S(10)}
            />
            <RadioGroup
              value={quality()}
              options={[
                { value: 'auto', label: 'Automatic quality' },
                { value: 'high', label: 'High quality' },
                { value: 'saver', label: 'Data saver' },
              ]}
              onChange={setQuality}
              rowHeight={tv() ? 60 : 44}
              width={content() - S(10)}
            />
          </view>,
        )}

        {section(
          'Library',
          <view display="flex" flexDirection="column" gap={S(3)}>
            <view display="flex" flexDirection="row" gap={S(3)}>
              <GhostButton
                label="Advanced"
                onPress={() => setAdvanced(true)}
                width={tv() ? 180 : 140}
                height={tv() ? 56 : 44}
              />
              <GhostButton
                label="About Sona"
                onPress={() => setAbout(true)}
                width={tv() ? 180 : 160}
                height={tv() ? 56 : 44}
              />
              <GhostButton
                label="What is measured?"
                onPress={() => setInfo(true)}
                width={tv() ? 260 : 190}
                height={tv() ? 56 : 44}
              />
            </view>
            <text fontSize={T.caption} color={C.dim}>
              Reset removes the local transcript and the generated covers.
            </text>
            <GhostButton
              label="Reset library"
              onPress={() => setReset(true)}
              width={tv() ? 200 : 160}
              height={tv() ? 56 : 44}
            />
          </view>,
        )}

        <view height={S(10)} />
      </Column>

      <Sheet
        visible={about() && mobile()}
        onRequestClose={() => setAbout(false)}
        label="About Sona"
        title="About Sona"
        height={aboutSheetHeight()}
      >
        <Column
          width={aboutWidth()}
          height={aboutSheetHeight() - 106}
          gap={S(4)}
          scroll="touch"
          selected={0}
        >
          {aboutBody(aboutWidth())}
        </Column>
      </Sheet>

      <Modal
        visible={about() && !mobile()}
        onRequestClose={() => setAbout(false)}
        label="About Sona"
        initialFocus={undefined}
      >
        <view
          x={Math.max(24, (viewport().width - aboutDialogWidth()) / 2)}
          y={Math.max(60, viewport().height / 2 - 220)}
          width={aboutDialogWidth()}
          color={C.surface}
          borderRadius={R.medium}
          padding={S(6)}
          display="flex"
          flexDirection="column"
          gap={S(4)}
          onMouseClick={() => true}
        >
          <Column
            width={aboutDialogContentWidth()}
            height={Math.min(440, viewport().height - 120)}
            gap={S(4)}
            scroll="auto"
            selected={0}
          >
            {aboutBody(aboutDialogContentWidth())}
          </Column>
        </view>
      </Modal>

      <Drawer
        visible={advanced()}
        onRequestClose={() => setAdvanced(false)}
        label="Advanced"
        title="Advanced"
        side="end"
        width={tv() ? 520 : 360}
      >
        <view display="flex" flexDirection="column" gap={S(4)} padding={S(4)}>
          <Checkbox
            label="Keep a local cache"
            checked={() => true}
            width={tv() ? 440 : 300}
            height={tv() ? 60 : 44}
          />
          <Checkbox
            label="Log frame times"
            checked={() => false}
            width={tv() ? 440 : 300}
            height={tv() ? 60 : 44}
          />
          <GhostButton label="Close" onPress={() => setAdvanced(false)} />
        </view>
      </Drawer>

      <Popover
        visible={info()}
        onRequestClose={() => setInfo(false)}
        label="What is measured?"
        anchor={() => ({
          x: (props.x ?? 0) + pad() + (tv() ? 180 : 140),
          y: tv() ? 500 : 430,
          width: tv() ? 180 : 160,
          height: tv() ? 56 : 44,
        })}
        width={300}
        height={190}
      >
        <view
          padding={S(4)}
          width={300}
          display="flex"
          flexDirection="column"
          gap={S(2)}
        >
          <text fontSize={T.label} color={C.text}>
            The frame budget
          </text>
          <text fontSize={T.caption} color={C.muted}>
            One panel period: 16.7 ms at 60 Hz, 8.3 ms at 120. The lab reports
            p50 and p99 of the interval and the frame's own work, so a slow
            frame is distinguishable from a rate request that did not land.
          </text>
        </view>
      </Popover>

      <Alert
        visible={reset()}
        title="Reset the library?"
        message="The local transcript and every generated cover will be recreated on the next launch."
        confirmLabel="Reset"
        destructive
        onConfirm={() => setReset(false)}
        onCancel={() => setReset(false)}
        onRequestClose={() => setReset(false)}
      />
    </view>
  );
}
