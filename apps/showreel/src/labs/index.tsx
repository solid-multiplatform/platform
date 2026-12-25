/** The Labs index: every lab with what it shows, or when it arrives. */
import { For, type JSX } from 'solid-js';
import { Button, Text, useTheme } from '@solid-multiplatform/platform/app';
import { RouteScroller, useGutter } from '../shell/RouteScroller';
import { useRouter } from '../shell/router';
import { labs } from './catalog';

export default function Labs(): JSX.Element {
  const router = useRouter();
  const theme = () => useTheme();
  const gutter = useGutter();
  return (
    <RouteScroller id="screen:labs">
      <Text id="labs.heading" size="headline" fontWeight={700}>
        Labs
      </Text>
      <For each={labs}>
        {(lab) => (
          // The status sits under its button, in the column's width: beside
          // it, in a row sized by its content, the text has no width to wrap
          // in and runs past the screen's edge on a phone. The group is a
          // plain view, not a Column: a Column is a scroller, and a scroller
          // per group would move inside the route's own as focus lands.
          <view
            id={'labs.row.' + lab.id}
            display="flex"
            flexDirection="column"
            gap={theme().spacing(1)}
            forwardFocus={0}
          >
            <Button
              id={'labs.' + lab.id}
              onPress={() => router.go('/lab/' + lab.id)}
            >
              {lab.title}
            </Button>
            <Text muted contain="width" marginRight={gutter()}>
              {lab.arrives === undefined
                ? lab.summary
                : 'Arrives with ' + lab.arrives}
            </Text>
          </view>
        )}
      </For>
    </RouteScroller>
  );
}
