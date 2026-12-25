// The device check of Audio Guide (hosts/roku/semantics.ts). Before the host
// starts, the fixture wraps the firmware's TextToSpeech and AudioGuide, so
// the console shows what the host asked of them and said:
//   HOST A11Y wrap=<ok|failed ...>        whether the wrappers are in place
//   HOST A11Y enabled=<true|false>        TextToSpeech.isEnabled() as asked
//   HOST A11Y handler set|cleared         TextToSpeech.setEventHandler
//   HOST A11Y event subtype=<n>           a TextToSpeech event the host got
//   HOST A11Y say <text> flush=<bool>     AudioGuide.say
//   HOST A11Y sink=<yes|no>               whether the app got a sink
// Three controls in a Column: Down moves the focus, OK toggles the checkbox.
// With Audio Guide off the console has `sink=no` and no handler or say line;
// with it on (Settings > Accessibility), each move says the control.
import { createSignal } from 'solid-js';
import { startApp } from '@solid-multiplatform/platform/host';
import { Column } from '@solid-multiplatform/platform/primitives';
import { rokuHost } from '@solid-multiplatform/platform/roku';

const log = (line: string) => console.log('HOST A11Y ' + line);

interface Speech {
  isEnabled(): boolean;
  setEventHandler(
    handler: ((event: { subtype?: unknown }) => void) | null,
  ): void;
}
interface Guide {
  say(text: string, flush: boolean, dontRepeat: boolean): number;
}
const runtime = (
  globalThis as unknown as {
    roku: {
      TextToSpeechHostFunc(): Speech;
      AudioGuideHostFunc(): Guide;
    };
  }
).roku;

try {
  const speech = runtime.TextToSpeechHostFunc.bind(runtime);
  const guide = runtime.AudioGuideHostFunc.bind(runtime);
  const wrappedSpeech = (): Speech => {
    const real = speech();
    return {
      isEnabled() {
        const on = real.isEnabled();
        log('enabled=' + on);
        return on;
      },
      setEventHandler(handler) {
        log(handler ? 'handler set' : 'handler cleared');
        real.setEventHandler(
          handler &&
            ((event) => {
              log('event subtype=' + String(event?.subtype));
              handler(event);
            }),
        );
      },
    };
  };
  const wrappedGuide = (): Guide => {
    const real = guide();
    return {
      say(text, flush, dontRepeat) {
        log(`say ${text} flush=${flush}`);
        return real.say(text, flush, dontRepeat);
      },
    };
  };
  runtime.TextToSpeechHostFunc = wrappedSpeech;
  runtime.AudioGuideHostFunc = wrappedGuide;
  log(
    runtime.TextToSpeechHostFunc === wrappedSpeech &&
      runtime.AudioGuideHostFunc === wrappedGuide
      ? 'wrap=ok'
      : 'wrap=failed (the runtime kept its own functions)',
  );
} catch (error) {
  log('wrap=failed ' + String(error));
}

function App() {
  const [checked, setChecked] = createSignal(false);
  const control = { width: 600, height: 90, color: '#333333ff' };
  return (
    <view width={1920} height={1080} color="#000000ff">
      <Column x={120} y={200} gap={30} autofocus>
        <view {...control} onEnter={() => log('enter One')}>
          <text x={24} y={20} fontSize={40} color="#ffffffff">
            One
          </text>
        </view>
        <view {...control} onEnter={() => log('enter Two')}>
          <text x={24} y={20} fontSize={40} color="#ffffffff">
            Two
          </text>
        </view>
        <view
          {...control}
          role="checkbox"
          ariaChecked={checked()}
          onEnter={() => setChecked((now) => !now)}
        >
          <text x={24} y={20} fontSize={40} color="#ffffffff">
            Autoplay
          </text>
        </view>
      </Column>
    </view>
  );
}

startApp(rokuHost({ namespace: 'a11y' }), (context) => {
  log('sink=' + (context.semantics ? 'yes' : 'no'));
  return <App />;
});
