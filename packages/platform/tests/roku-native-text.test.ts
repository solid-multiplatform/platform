import * as v from 'vitest';
import type { EditorOptions } from '@solid-multiplatform/platform/editor';
import { rokuEditorHost } from '../hosts/roku/editor.js';
import { createNativeTextEntry } from '../hosts/roku/native-text-entry.js';
import type { NativeTextRequest } from '../hosts/roku/native-text-types.js';

const setup = () => {
  const parent = { children: [] as Array<{ props: Record<string, unknown> }> };
  const entry = createNativeTextEntry(parent);
  const events: unknown[] = [];
  const request = {
    title: 'Sign in',
    initial: '',
    numeric: false,
    secret: false,
    maximumLength: 60,
    confirm: 'Done',
    change: (value: string) => events.push(['change', value]),
    done: (value: string) => events.push(['done', value]),
    cancel: () => events.push(['cancel']),
    failed: () => events.push(['failed']),
  };
  return { parent, entry, events, request };
};

v.describe('Roku native text entry', () => {
  v.it('passes voice/domain and returns the entered text', () => {
    const { parent, entry, events, request } = setup();
    const handle = entry.open({
      ...request,
      domain: 'email',
      voice: false,
    });
    const node = parent.children[0];
    v.expect(node.props.request).toMatchObject({
      domain: 'email',
      voice: false,
      numeric: false,
    });

    (node.props.onResult as (value: unknown) => void)({
      action: 'done',
      text: 'ada@example.test',
    });
    v.expect(events).toEqual([['done', 'ada@example.test']]);
    v.expect(entry.ownsInput()).toBe(false);
    handle.close();
    v.expect(parent.children).toHaveLength(0);
  });

  v.it('wires PIN requests and rejects non-numeric edits', () => {
    const { parent, entry, events, request } = setup();
    entry.open({ ...request, numeric: true, initial: '12' });
    const node = parent.children[0];
    v.expect(node.props.request).toMatchObject({
      numeric: true,
      initial: '12',
    });

    (node.props.onEdit as (value: unknown) => void)({ text: '123' });
    v.expect(events).toContainEqual(['change', '123']);
    (node.props.onEdit as (value: unknown) => void)({ text: '12a' });
    v.expect(events.at(-1)).toEqual(['failed']);
    v.expect(parent.children).toHaveLength(0);
  });

  it_cleanup();
});

v.describe('Roku editor: which dialog a field opens', () => {
  /** The request the editor sends for a field of `purpose`. */
  const requestFor = (purpose: EditorOptions['purpose']) => {
    let sent: NativeTextRequest | undefined;
    const host = rokuEditorHost(
      {
        open(request) {
          sent = request;
          return { close() {} };
        },
        ownsInput: () => sent !== undefined,
      },
      () => {},
    );
    host.createEditor({ label: 'Field', purpose, onChange() {} }).focus();
    return sent!;
  };

  v.it('a one-time code opens the PIN pad, with room for 8 digits', () => {
    const request = requestFor('one-time-code');
    // Not the keyboard's 1024: the PIN pad draws one slot per digit. Not
    // its own 4 either: a 6-digit code would not fit.
    v.expect(request).toMatchObject({
      numeric: true,
      secret: false,
      domain: undefined,
      maximumLength: 8,
    });
  });

  v.it('a number opens the keyboard dialog in its numeric domain', () => {
    const request = requestFor('number');
    v.expect(request).toMatchObject({
      numeric: false,
      domain: 'numeric',
      secret: false,
      maximumLength: 1024,
    });
  });

  v.it('text, e-mail and passwords open the keyboard dialog', () => {
    v.expect(requestFor('text')).toMatchObject({
      numeric: false,
      domain: undefined,
      secret: false,
      maximumLength: 1024,
    });
    v.expect(requestFor('email')).toMatchObject({
      numeric: false,
      domain: 'email',
      maximumLength: 1024,
    });
    for (const purpose of ['current-password', 'new-password'] as const)
      v.expect(requestFor(purpose)).toMatchObject({
        numeric: false,
        domain: undefined,
        secret: true,
        maximumLength: 1024,
      });
  });
});

function it_cleanup() {
  v.it('close is idempotent and removes the dialog node', () => {
    const { parent, entry, request } = setup();
    const handle = entry.open(request);
    handle.close();
    handle.close();
    v.expect(parent.children).toHaveLength(0);
    v.expect(entry.ownsInput()).toBe(false);
  });
}
