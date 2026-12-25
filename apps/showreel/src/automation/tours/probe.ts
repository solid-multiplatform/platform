/**
 * The probe tour (design 10): the Services lab, every unattended service
 * probe (one APP_RESULT `probe/services/probe` whose data names every
 * `ServiceName`), then the lab with its rows filled in, audited.
 */
import type { Tour } from '../tour';

export const probe: Tour = {
  name: 'probe',
  cases: () => [
    {
      name: 'services',
      steps: [
        { do: 'go', route: '/lab/services' },
        { do: 'waitIdle' },
        { do: 'probe' },
        { do: 'waitIdle' },
        { do: 'snapshot' },
        { do: 'expect', route: 'lab', focusVisible: true },
        { do: 'audit' },
        { do: 'expect', findings: 0, textUnmeasured: 0 },
        { do: 'mark', name: 'probe-services' },
      ],
    },
  ],
};
