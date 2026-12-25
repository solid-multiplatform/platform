/**
 * An honest placeholder for a product screen that is not built yet: its
 * title and what it waits for, and a way on to the Labs. The smoke tour
 * reports such a route as `pending`, not as a pass.
 */
import type { JSX } from 'solid-js';
import { Button, Text } from '@solid-multiplatform/platform/app';
import { RouteScroller, useGutter } from '../shell/RouteScroller';
import { useRouter } from '../shell/router';
import { pendingOf } from '../routes';

export function Pending(props: { heading?: string }): JSX.Element {
  const router = useRouter();
  const gutter = useGutter();
  const route = router.current().def;
  return (
    <RouteScroller id={'screen:' + route.id}>
      <Text id={route.id + '.heading'} size="headline" fontWeight={700}>
        {props.heading ?? route.title}
      </Text>
      <Text
        id={route.id + '.pending'}
        muted
        contain="width"
        marginRight={gutter()}
      >
        {pendingOf(router.current()) ?? ''}
      </Text>
      <Button id={route.id + '.labs'} onPress={() => router.go('/labs')}>
        Open Labs
      </Button>
    </RouteScroller>
  );
}
