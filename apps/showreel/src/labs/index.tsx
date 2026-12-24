/** The Labs index: every lab with what it shows and when it arrives. */
import { For, type JSX } from 'solid-js';
import { Button, Row, Text, useTheme } from '@solid-multiplatform/platform/app';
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
          <Row id={'labs.row.' + lab.id} gap={theme().spacing(4)}>
            <Button
              id={'labs.' + lab.id}
              onPress={() => router.go('/lab/' + lab.id)}
            >
              {lab.title}
            </Button>
            <Text muted contain="width" marginRight={gutter()}>
              {'Arrives with ' + lab.arrives}
            </Text>
          </Row>
        )}
      </For>
    </RouteScroller>
  );
}
