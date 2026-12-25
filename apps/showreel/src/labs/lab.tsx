/**
 * One lab, by id: the lab's screen once its unit has landed, else what it
 * will show and when it arrives. Each lab's screen is its own lazy module.
 */
import type { Component, JSX } from 'solid-js';
import { Text } from '@solid-multiplatform/platform/app';
import { lazy } from '@solid-multiplatform/platform/primitives';
import { RouteScroller, useGutter } from '../shell/RouteScroller';
import { useRouter } from '../shell/router';
import { labById } from './catalog';

const screens: Readonly<Record<string, Component>> = {
  diagnostics: lazy(() => import('./Diagnostics')),
  services: lazy(() => import('./services/index')),
  input: lazy(() => import('./input/index')),
};

export default function Lab(): JSX.Element {
  const router = useRouter();
  const gutter = useGutter();
  const id = router.current().params['lab'] ?? '';
  const lab = labById(id);
  const Screen = lab?.arrives === undefined ? screens[id] : undefined;
  if (Screen !== undefined) return <Screen />;
  return (
    <RouteScroller id="screen:lab">
      <Text id={'lab:' + id} size="headline" fontWeight={700}>
        {lab?.title ?? 'Unknown lab'}
      </Text>
      <Text id={id + '.summary'} contain="width" marginRight={gutter()}>
        {lab?.summary ?? 'There is no lab called ' + id + '.'}
      </Text>
      <Text id={id + '.status'} muted contain="width" marginRight={gutter()}>
        {lab?.arrives === undefined ? '' : 'Arrives with ' + lab.arrives + '.'}
      </Text>
    </RouteScroller>
  );
}
