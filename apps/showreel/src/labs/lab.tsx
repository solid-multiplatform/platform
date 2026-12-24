/** One lab, by id. Until its unit lands it says what it will show. */
import type { JSX } from 'solid-js';
import { Text } from '@solid-multiplatform/platform/app';
import { RouteScroller, useGutter } from '../shell/RouteScroller';
import { useRouter } from '../shell/router';
import { labById } from './catalog';

export default function Lab(): JSX.Element {
  const router = useRouter();
  const gutter = useGutter();
  const id = router.current().params['lab'] ?? '';
  const lab = labById(id);
  return (
    <RouteScroller id="screen:lab">
      <Text id={'lab:' + id} size="headline" fontWeight={700}>
        {lab?.title ?? 'Unknown lab'}
      </Text>
      <Text id={id + '.summary'} contain="width" marginRight={gutter()}>
        {lab?.summary ?? 'There is no lab called ' + id + '.'}
      </Text>
      <Text id={id + '.status'} muted contain="width" marginRight={gutter()}>
        {lab === undefined ? '' : 'Arrives with ' + lab.arrives + '.'}
      </Text>
    </RouteScroller>
  );
}
