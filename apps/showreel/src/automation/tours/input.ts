/**
 * The input tour (design 10): the Input lab walked with the keys every
 * target has (a remote's arrows, OK and Back), so it runs the same on a TV,
 * a phone and a desktop. The pointer half (hover, right click, wheel, drag)
 * needs a real pointer: tests/web.e2e.mjs drives it in the browsers.
 */
import type { Tour } from '../tour';

export const input: Tour = {
  name: 'input',
  cases: () => [
    {
      name: 'controls',
      steps: [
        { do: 'go', route: '/lab/input' },
        { do: 'waitIdle' },
        { do: 'expect', route: 'lab', focus: 'input.play' },
        { do: 'press', key: 'Right', times: 2 },
        { do: 'expect', focus: 'input.mylist' },
        { do: 'press', key: 'Enter' },
        { do: 'expect', text: { 'input.last': 'Last: My List' } },
      ],
    },
    {
      // Enter opens the menu at the control, Down and Enter choose, focus
      // comes back; Back closes it without a choice.
      name: 'context-menu',
      steps: [
        { do: 'press', key: 'Down' },
        { do: 'expect', focus: 'input.context' },
        { do: 'press', key: 'Enter' },
        { do: 'waitIdle' },
        { do: 'mark', name: 'input-context-menu' },
        { do: 'press', key: 'Down' },
        { do: 'press', key: 'Enter' },
        { do: 'waitIdle' },
        {
          do: 'expect',
          focus: 'input.context',
          text: { 'input.last': 'Last: context: Rename' },
        },
        { do: 'press', key: 'Enter' },
        { do: 'waitIdle' },
        { do: 'press', key: 'Back' },
        { do: 'waitIdle' },
        {
          do: 'expect',
          route: 'lab',
          focus: 'input.context',
          text: { 'input.last': 'Last: context: Rename' },
        },
      ],
    },
    {
      // Down into the virtual list and along it: the status follows.
      name: 'list',
      steps: [
        { do: 'press', key: 'Down' },
        { do: 'expect', focus: 'input.rows.0' },
        { do: 'press', key: 'Down', times: 7 },
        { do: 'waitIdle' },
        {
          do: 'expect',
          focus: 'input.rows.7',
          focusVisible: true,
          text: { 'input.row': 'Row 8 of 200' },
        },
        { do: 'audit' },
        { do: 'expect', findings: 0, textUnmeasured: 0 },
        { do: 'mark', name: 'input-list' },
      ],
    },
  ],
};
