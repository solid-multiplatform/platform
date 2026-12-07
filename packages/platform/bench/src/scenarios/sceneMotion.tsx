import type { ElementNode } from '@solid-multiplatform/platform';
import type { Scenario } from '../scenario.js';

const small = { x: 70, y: 90, alpha: 1, scale: 1 };
const large = { x: 310, y: 200, alpha: 0.8, scale: 2 };
let cover!: ElementNode;

const sceneMotion: Scenario = {
  id: 'scene-motion',
  title: 'Move, scale and fade a fixed-size cover in one renderer run',
  App: () => (
    <view
      ref={cover}
      {...small}
      width={140}
      height={140}
      pivot={0}
      color={0x263f8dff}
    >
      <view x={16} y={16} width={108} height={108} color={0x5575c4ff} />
      <view x={24} y={98} width={52} height={14} color={0xffe9d0ff} />
    </view>
  ),
  step(i) {
    cover
      .animate(i % 2 === 0 ? large : small, {
        duration: 120,
        easing: 'ease-out',
      })
      .start();
    return null;
  },
  probe: () => ({
    x: cover.x,
    y: cover.y,
    alpha: cover.alpha,
    scale: cover.scale,
  }),
  warmup: 4,
  measured: 8,
  cycle: 2,
};

export default sceneMotion;
