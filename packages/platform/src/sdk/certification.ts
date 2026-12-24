export interface RokuCertificationMetrics {
  /** Cold launch to first interactive frame. */
  launchMs: number;
  /** Worst scene transition. */
  sceneSwitchMs: number;
  /** Worst key-to-visible-response time. */
  keyResponseMs: number;
  /** Packaged application size. */
  packageBytes: number;
}

export interface CertificationBudgets {
  launchMs: number;
  sceneSwitchMs: number;
  keyResponseMs: number;
  packageBytes: number;
}

/**
 * The limits `solid-platform certify roku` and `package roku` hold an app to.
 * Roku's live certification criteria page could not be read when these were
 * last checked (2026-12), so each says where its figure comes from.
 */
export const ROKU_CERTIFICATION_BUDGETS: CertificationBudgets = Object.freeze({
  // Roku's channel behavior analysis test: a fully rendered home screen
  // within 15 s of launch on a Roku Streaming Stick+ (20 s on a Roku Express),
  // measured to the AppLaunchComplete beacon.
  launchMs: 15_000,
  // An internal target. Roku publishes no screen-switch limit.
  sceneSwitchMs: 3_000,
  // Roku's UI guidelines: the app responds to a remote button press within
  // 250 ms.
  keyResponseMs: 250,
  // An internal target: the 4 MB package limit developers report from
  // Roku's static analysis. It is not in Roku's documentation we could read,
  // and whether it means 4,000,000 or 4,194,304 bytes is unverified;
  // `package roku` refuses a larger ZIP, `build roku` only warns.
  packageBytes: 4 * 1024 * 1024,
});

export interface CertificationFailure {
  metric: keyof CertificationBudgets;
  /** The measured value; NaN when the metric is missing. */
  actual: number;
  limit: number;
  /**
   * `missing`: the metrics have no measurement for it (no finite number, or a
   * negative one). `over`: it exceeds the limit.
   */
  reason: 'missing' | 'over';
}

export interface CertificationResult {
  pass: boolean;
  failures: CertificationFailure[];
  metrics: Partial<Record<keyof CertificationBudgets, unknown>>;
}

/**
 * Evaluate measured Roku startup/scene/input/package metrics against the gate.
 * Every metric is required: one that is absent, or is not a finite number
 * of zero or more (a string, NaN, null, a negative time or size), fails as
 * `missing`.
 */
export function checkRokuCertification(
  metrics: Partial<Record<keyof CertificationBudgets, unknown>>,
  budgets: CertificationBudgets = ROKU_CERTIFICATION_BUDGETS,
): CertificationResult {
  const failures: CertificationFailure[] = [];
  for (const metric of Object.keys(budgets) as (keyof CertificationBudgets)[]) {
    const value = metrics[metric];
    const limit = budgets[metric];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      failures.push({ metric, actual: NaN, limit, reason: 'missing' });
    else if (value > limit)
      failures.push({ metric, actual: value, limit, reason: 'over' });
  }
  return { pass: failures.length === 0, failures, metrics };
}
