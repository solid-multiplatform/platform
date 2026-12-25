import * as v from 'vitest';
import {
  checkRokuCertification,
  ROKU_CERTIFICATION_BUDGETS,
} from '../src/sdk/certification.js';

const passing = {
  launchMs: 10_000,
  sceneSwitchMs: 1_500,
  keyResponseMs: 120,
  packageBytes: 3 * 1024 * 1024,
};

v.describe('Roku certification gate', () => {
  v.it('accepts metrics at or under every budget', () => {
    const result = checkRokuCertification(passing);
    v.expect(result.pass).toBe(true);
    v.expect(result.failures).toEqual([]);
    v.expect(ROKU_CERTIFICATION_BUDGETS).toEqual({
      launchMs: 15_000,
      sceneSwitchMs: 3_000,
      keyResponseMs: 250,
      packageBytes: 4 * 1024 * 1024,
    });
  });

  v.it('reports every exceeded budget', () => {
    const result = checkRokuCertification({
      launchMs: 15_001,
      sceneSwitchMs: 3_001,
      keyResponseMs: 251,
      packageBytes: 4 * 1024 * 1024 + 1,
    });
    v.expect(result.pass).toBe(false);
    v.expect(result.failures).toEqual([
      { metric: 'launchMs', actual: 15_001, limit: 15_000, reason: 'over' },
      { metric: 'sceneSwitchMs', actual: 3_001, limit: 3_000, reason: 'over' },
      { metric: 'keyResponseMs', actual: 251, limit: 250, reason: 'over' },
      {
        metric: 'packageBytes',
        actual: 4 * 1024 * 1024 + 1,
        limit: 4 * 1024 * 1024,
        reason: 'over',
      },
    ]);
  });

  v.it('accepts exact boundary values and custom budgets', () => {
    v.expect(
      checkRokuCertification({
        launchMs: 15_000,
        sceneSwitchMs: 3_000,
        keyResponseMs: 250,
        packageBytes: 4 * 1024 * 1024,
      }).pass,
    ).toBe(true);
    v.expect(
      checkRokuCertification(passing, {
        launchMs: 1,
        sceneSwitchMs: 1,
        keyResponseMs: 1,
        packageBytes: 1,
      }).failures,
    ).toHaveLength(4);
  });

  v.it('fails every metric an empty file does not measure', () => {
    const result = checkRokuCertification({});
    v.expect(result.pass).toBe(false);
    v.expect(result.failures).toEqual(
      (
        ['launchMs', 'sceneSwitchMs', 'keyResponseMs', 'packageBytes'] as const
      ).map((metric) => ({
        metric,
        actual: NaN,
        limit: ROKU_CERTIFICATION_BUDGETS[metric],
        reason: 'missing',
      })),
    );
  });

  v.it(
    'counts a string, NaN, null, Infinity or a negative number as missing, not as a pass',
    () => {
      for (const value of ['1200', 'fast', NaN, null, Infinity, -1, -0.5]) {
        const result = checkRokuCertification({ ...passing, launchMs: value });
        v.expect(result.pass).toBe(false);
        v.expect(result.failures).toEqual([
          { metric: 'launchMs', actual: NaN, limit: 15_000, reason: 'missing' },
        ]);
      }
    },
  );
});
