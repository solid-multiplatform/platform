// The Image primitive maps its props onto the node props of the scene
// contract (placeholderSrc, fallbackSrc, placeholderColor, textureOptions)
// and onEvent, with no image loading of its own; ElementNode's src rules
// (images-17). Read on the DOM test backend, which stores the image props
// and loads nothing. What WebGL draws of them: tests/webgl/image.test.tsx.
import * as v from 'vitest';
import { createSignal } from 'solid-js';
import { imageStats, type ElementNode } from '@solid-multiplatform/platform';
import { Image } from '@solid-multiplatform/platform/primitives';
import { renderer } from './setup.js';

type Backend = {
  src: string | null;
  placeholderSrc: string | null;
  fallbackSrc: string | null;
  placeholderColor: number;
  color: number;
  textureOptions: { resizeMode?: object; keepPrevious?: boolean } | null;
  emit(event: string, data?: unknown): void;
};
const backend = (node: ElementNode) => node.lng as unknown as Backend;

v.describe('Image', () => {
  let constructed = 0;
  const NativeImage = window.Image;
  v.beforeEach(() => {
    constructed = 0;
    window.Image = class extends NativeImage {
      constructor(width?: number, height?: number) {
        super(width, height);
        constructed++;
      }
    } as typeof window.Image;
  });
  v.afterEach(() => {
    window.Image = NativeImage;
  });

  v.it('forwards its props to the node and loads nothing itself', () => {
    let node!: ElementNode;
    const dispose = renderer.render(() => (
      <Image
        ref={node}
        width={200}
        height={300}
        src="poster.png"
        placeholder="blur.png"
        fallback="broken.png"
        placeholderColor="#202020ff"
        fit="cover"
        focalPoint={{ x: 0.25, y: 0 }}
        keepPrevious
      />
    ));
    try {
      const lng = backend(node);
      v.expect(lng.src).toBe('poster.png');
      v.expect(lng.placeholderSrc).toBe('blur.png');
      v.expect(lng.fallbackSrc).toBe('broken.png');
      v.expect(lng.placeholderColor).toBe(0x202020ff);
      v.expect(lng.color).toBe(0xffffffff);
      v.expect(lng.textureOptions).toEqual({
        resizeMode: { type: 'cover', clipX: 0.25, clipY: 0 },
        keepPrevious: true,
      });
      v.expect(constructed, 'window.Image constructions').toBe(0);
    } finally {
      dispose();
    }
  });

  v.it('fit contain and fill, and the textureOptions it is given', () => {
    const [fit, setFit] = createSignal<'contain' | 'fill'>('contain');
    let node!: ElementNode;
    const dispose = renderer.render(() => (
      <Image
        ref={node}
        width={100}
        height={100}
        src="a.png"
        fit={fit()}
        textureOptions={{ preload: true }}
      />
    ));
    try {
      v.expect(backend(node).textureOptions).toEqual({
        preload: true,
        resizeMode: { type: 'contain' },
      });
      setFit('fill');
      v.expect(backend(node).textureOptions).toEqual({ preload: true });
    } finally {
      dispose();
    }
  });

  v.it(
    'without a src the placeholder is the image; with neither, nothing is drawn',
    () => {
      const [src, setSrc] = createSignal<string | null>(null);
      const [placeholder, setPlaceholder] = createSignal<string | undefined>(
        'blur.png',
      );
      let node!: ElementNode;
      const dispose = renderer.render(() => (
        <Image
          ref={node}
          width={100}
          height={100}
          src={src()}
          placeholder={placeholder()}
          fallback="broken.png"
          color={0xff0000ff}
        />
      ));
      try {
        const lng = backend(node);
        v.expect(lng.src).toBe('blur.png');
        v.expect(lng.placeholderSrc).toBe(null);
        v.expect(lng.fallbackSrc).toBe(null);
        v.expect(lng.color).toBe(0xff0000ff);
        setPlaceholder(undefined);
        v.expect(lng.src).toBe(null);
        v.expect(lng.color, 'nothing drawn').toBe(0);
        // The tint comes back with the image (images-v02: it stayed 0).
        setSrc('a.png');
        v.expect(lng.src).toBe('a.png');
        v.expect(lng.color).toBe(0xff0000ff);
        setSrc('');
        v.expect(lng.src).toBe(null);
        v.expect(lng.color).toBe(0);
        setSrc('b.png');
        v.expect(lng.color).toBe(0xff0000ff);
      } finally {
        dispose();
      }
    },
  );

  v.it(
    'onLoad and onError are onEvent handlers, next to the ones given',
    () => {
      const heard: string[] = [];
      let node!: ElementNode;
      const dispose = renderer.render(() => (
        <Image
          ref={node}
          width={100}
          height={100}
          src="a.png"
          onLoad={(target, payload) => {
            v.expect(target).toBe(node);
            heard.push(`onLoad ${payload.dimensions.w}`);
          }}
          onError={(_target, payload) => {
            heard.push(`onError ${payload.error.message}`);
          }}
          onEvent={{
            loaded: () => heard.push('onEvent.loaded'),
            inViewport: () => heard.push('onEvent.inViewport'),
          }}
        />
      ));
      try {
        const lng = backend(node);
        lng.emit('loaded', { type: 'texture', dimensions: { w: 64, h: 32 } });
        lng.emit('failed', { type: 'texture', error: new Error('404') });
        lng.emit('inViewport', {});
        v.expect(heard).toEqual([
          'onEvent.loaded',
          'onLoad 64',
          'onError 404',
          'onEvent.inViewport',
        ]);
        v.expect(constructed, 'window.Image constructions').toBe(0);
      } finally {
        dispose();
      }
    },
  );
  v.it(
    'with no image at all it draws the placeholder colour; onLoad and onError hear src only',
    () => {
      const heard: string[] = [];
      const [src, setSrc] = createSignal<string | null>(null);
      const [placeholder, setPlaceholder] = createSignal<string | undefined>(
        undefined,
      );
      let node!: ElementNode;
      const dispose = renderer.render(() => (
        <Image
          ref={node}
          width={100}
          height={100}
          src={src()}
          placeholder={placeholder()}
          placeholderColor="#202020ff"
          onLoad={() => heard.push('onLoad')}
          onError={() => heard.push('onError')}
          onEvent={{ loaded: () => heard.push('onEvent.loaded') }}
        />
      ));
      try {
        const lng = backend(node);
        v.expect(lng.src).toBe(null);
        v.expect(lng.color, 'a node of the placeholder colour').toBe(
          0x202020ff,
        );
        // The placeholder drawn as the image is not src: onLoad and onError
        // stay silent (onEvent hears the node).
        setPlaceholder('blur.png');
        v.expect(lng.src).toBe('blur.png');
        v.expect(lng.color).toBe(0xffffffff);
        lng.emit('loaded', { type: 'texture', dimensions: { w: 8, h: 8 } });
        lng.emit('failed', { type: 'texture', error: new Error('404') });
        v.expect(heard).toEqual(['onEvent.loaded']);
        setSrc('a.png');
        lng.emit('loaded', { type: 'texture', dimensions: { w: 64, h: 32 } });
        lng.emit('failed', { type: 'texture', error: new Error('404') });
        v.expect(heard).toEqual([
          'onEvent.loaded',
          'onEvent.loaded',
          'onLoad',
          'onError',
        ]);
        // Cleared again, with no placeholder: the colour, not a hole.
        setPlaceholder(undefined);
        setSrc(null);
        v.expect(lng.color).toBe(0x202020ff);
      } finally {
        dispose();
      }
    },
  );
});

v.describe('ElementNode src', () => {
  v.it('null or empty clears the backend src', () => {
    const [src, setSrc] = createSignal<string | null>('a.png');
    let node!: ElementNode;
    const dispose = renderer.render(() => (
      <view ref={node} width={10} height={10} src={src()} />
    ));
    try {
      v.expect(backend(node).src).toBe('a.png');
      setSrc(null);
      v.expect(backend(node).src).toBe(null);
      setSrc('b.png');
      v.expect(backend(node).src).toBe('b.png');
      setSrc('');
      v.expect(backend(node).src).toBe(null);
    } finally {
      dispose();
    }
  });

  v.it('keeps a colour the app set; switches only the one it chose', () => {
    const [src, setSrc] = createSignal<string | null>(null);
    let tinted!: ElementNode;
    let plain!: ElementNode;
    const dispose = renderer.render(() => (
      <view width={20} height={10}>
        <view
          ref={tinted}
          width={10}
          height={10}
          color={0x00ff00ff}
          src={src()}
        />
        <view ref={plain} x={10} width={10} height={10} src={src()} />
      </view>
    ));
    try {
      v.expect(backend(tinted).color).toBe(0x00ff00ff);
      v.expect(backend(plain).color, 'no src, no colour').toBe(0);
      setSrc('a.png');
      v.expect(backend(tinted).color).toBe(0x00ff00ff);
      v.expect(backend(plain).color, 'an untinted image').toBe(0xffffffff);
      setSrc(null);
      v.expect(backend(tinted).color, "the app's tint (images-17)").toBe(
        0x00ff00ff,
      );
      v.expect(backend(plain).color).toBe(0);
      // Once the app writes a colour, it is the app's.
      plain.color = 0x0000ffff;
      setSrc('b.png');
      setSrc(null);
      v.expect(backend(plain).color).toBe(0x0000ffff);
    } finally {
      dispose();
    }
  });
});

v.describe('imageStats', () => {
  v.it('says the DOM test backend reports no image memory', () => {
    v.expect(imageStats()).toEqual({
      available: false,
      reason: 'the backend reports no image memory',
    });
  });
});
