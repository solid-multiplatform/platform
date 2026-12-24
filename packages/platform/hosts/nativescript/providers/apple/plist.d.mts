/** What an app's Info.plist must declare for the services it uses. */
export interface AppleInfoPlistRequirements {
  /** Keys whose value is the sentence the permission prompt shows. */
  usageDescriptions: string[];
  /** Other keys whose value only the app can write. */
  infoPlistKeys: string[];
  /** Values of `UIBackgroundModes`. */
  backgroundModes: string[];
  /** Selected services with no Apple provider for this form. */
  unavailable: string[];
}

export function appleInfoPlistRequirements(
  services: readonly string[],
  form: 'phone' | 'tv',
): AppleInfoPlistRequirements;
