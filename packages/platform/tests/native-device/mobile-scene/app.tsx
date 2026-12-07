// Shared simulator/emulator fixture. Both use their real font atlas, renderer,
// platform viewport and the KeyBridge that the native host hands to startApp.
import { File, knownFolders } from '@nativescript/core';
import {
  activeElement,
  loadFonts,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';
import { viewport } from '@solid-multiplatform/platform/viewport';
import { createSignal, onCleanup, onMount } from 'solid-js';

export function mountMobileScene(
  fontRoot: string,
  host: { target: string; keys: { tap(key: string): boolean } },
) {
  const report = File.fromPath(
    knownFolders.documents().path + '/mobile-scene.json',
  );
  const lato = {
    type: 'msdf' as const,
    fontFamily: 'Lato',
    atlasUrl: fontRoot + '/Lato-Regular.msdf.png',
    atlasDataUrl: fontRoot + '/Lato-Regular.msdf.json',
  };
  let left: ElementNode, right: ElementNode, text: ElementNode;
  const app = () => {
    const [count, setCount] = createSignal(0);
    let live = true;
    onCleanup(() => {
      live = false;
    });
    onMount(async () => {
      try {
        // Wait for both the glyph metrics and the MSDF texture atlas to upload
        // before signalling the driver to take the screenshot.
        await loadFonts([lato]);
        // Flex waits for the font before measuring its text child.
        for (
          let i = 0;
          live && i < 200 && !(text.width > 0 && right.x > 80);
          i++
        )
          await new Promise((resolve) => setTimeout(resolve, 50));
        if (!live) return;
        left.setFocus();
        await Promise.resolve();
        host.keys.tap('ArrowRight');
        await Promise.resolve();
        host.keys.tap('Enter');
        if (activeElement() !== right || count() !== 1)
          throw new Error(
            'host key bridge did not move focus and activate the right button',
          );
        // Let the renderer paint the uploaded glyphs and activated button.
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        if (!live) return;
        await report.writeText(
          JSON.stringify({
            width: viewport().width,
            height: viewport().height,
            count: count(),
            textWidth: text.width,
            left: { x: left.absX, y: left.absY },
            right: { x: right.absX, y: right.absY },
          }),
        );
      } catch (error) {
        await report.writeText(JSON.stringify({ error: String(error) }));
      }
    });
    return (
      <view
        width={viewport().width}
        height={viewport().height}
        color={0x101820ff}
      >
        <view
          x={12}
          y={100}
          width={286}
          height={80}
          display="flex"
          flexDirection="row"
          alignItems="center"
          justifyContent="flexStart"
          gap={12}
          padding={[0, 8]}
        >
          <view
            ref={left}
            width={64}
            height={40}
            color={0x912a45ff}
            onRight={() => {
              right.setFocus();
              return true;
            }}
          />
          <text
            ref={text}
            skipFocus
            fontFamily="Lato"
            fontSize={20}
            color={0xffffffff}
          >
            Mobile
          </text>
          <view
            ref={right}
            width={64}
            height={40}
            color={count() ? 0x31ac75ff : 0x204060ff}
            onEnter={() => {
              setCount(count() + 1);
              return true;
            }}
          />
        </view>
      </view>
    );
  };
  return startApp(
    nativeHost({ form: host.target === 'ios' ? 'ios' : 'phone', host }),
    app,
    {
      fonts: [lato],
    },
  );
}
