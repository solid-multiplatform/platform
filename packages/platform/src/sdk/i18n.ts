import { createSignal, type Accessor } from 'solid-js';
import { peekService } from './registry.js';

export type TextDirection = 'ltr' | 'rtl';
export type Messages = Record<string, string>;
export type MessageTable = Record<string, Messages>;

/**
 * Languages written right-to-left. The base language subtag is checked, so
 * `ar-EG`, `he-IL` and `fa-IR` all resolve correctly.
 */
const RTL_LANGUAGES = new Set([
  'ar',
  'arc',
  'ckb',
  'dv',
  'fa',
  'he',
  'ks',
  'ku',
  'ps',
  'sd',
  'ug',
  'ur',
  'yi',
]);

export function isRTL(locale: string): boolean {
  return RTL_LANGUAGES.has(locale.toLowerCase().split(/[-_]/)[0]!);
}

/** Text direction for a locale. */
export function textDirection(locale: string): TextDirection {
  return isRTL(locale) ? 'rtl' : 'ltr';
}

const [textScale, setTextScaleSignal] = createSignal(1);
const [highContrast, setHighContrastSignal] = createSignal(false);
const [boldText, setBoldTextSignal] = createSignal(false);

/**
 * The user's text size as a factor of the default: Android's `fontScale`,
 * iOS Dynamic Type. The host's `preferences` service sets it (see
 * `bindPreferences`); 1 where the host cannot read it.
 */
export const useTextScale: Accessor<number> = textScale;
/**
 * Whether the user asks for more contrast: iOS Increase Contrast, Android's
 * contrast level and high-contrast text, the browser's
 * `prefers-contrast: more`. Set from the host's `preferences` service.
 */
export const useHighContrast: Accessor<boolean> = highContrast;
/**
 * Whether the user asks for bold text: iOS Bold Text, Android 12's font
 * weight adjustment. Set from the host's `preferences` service; false where
 * the host cannot read it (browsers).
 */
export const useBoldText: Accessor<boolean> = boldText;

/**
 * What the host knows about the user's language, and where it shows the app's
 * choice outside the scene (the page's `lang`/`dir` on the web, for example).
 */
export interface LocalePort {
  /** The user's preferred locale, as a BCP 47 tag. */
  current(): string;
  /** The app switched locale. A host with nothing to update leaves it out. */
  apply?(locale: string, direction: TextDirection): void;
  /**
   * Calls `listener` when the user's preferred locale changed; `current()`
   * then gives the new one. Returns the function that stops listening. A
   * host that cannot tell leaves this out.
   */
  subscribe?(listener: () => void): () => void;
}

declare module './registry.js' {
  interface ServiceProviders {
    locale: LocalePort;
  }
}

/**
 * Scale every design-token font size. Clamped to 0.5–3 so a corrupt host value
 * cannot make the UI unusable. Mirrors iOS Dynamic Type and Android
 * `fontScale`.
 */
export function setTextScale(scale: number): void {
  if (!Number.isFinite(scale)) return;
  const next = Math.min(3, Math.max(0.5, scale));
  setTextScaleSignal(next);
}

/** Toggle the high-contrast palette. */
export function setHighContrast(enabled: boolean): void {
  setHighContrastSignal(enabled);
}

/** Set `useBoldText`. */
export function setBoldText(enabled: boolean): void {
  setBoldTextSignal(enabled);
}

export interface I18nOptions {
  locale?: string;
  fallbackLocale?: string;
  /** Locale-keyed messages: `{ en: { save: 'Save' }, ar: { save: 'حفظ' } }`. */
  messages?: MessageTable;
}

export interface I18n {
  locale: Accessor<string>;
  fallbackLocale: Accessor<string>;
  setLocale(locale: string): void;
  setMessages(locale: string, messages: Messages): void;
  /** Look up a message with locale fallback, without interpolation. */
  message(key: string): string;
  /**
   * Translate `key`. `{name}` placeholders are interpolated. A numeric
   * `params.count` selects the `Intl.PluralRules` category: `key.one`,
   * `key.other`, and so on, falling back to `key`.
   */
  t(key: string, params?: Record<string, string | number>): string;
  dir: Accessor<TextDirection>;
  textScale: Accessor<number>;
  setTextScale(scale: number): void;
  highContrast: Accessor<boolean>;
  setHighContrast(enabled: boolean): void;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  formatDate(
    value: Date | number | string,
    options?: Intl.DateTimeFormatOptions,
  ): string;
  formatRelativeTime(
    value: number,
    unit?: Intl.RelativeTimeFormatUnit,
    options?: Intl.RelativeTimeFormatOptions,
  ): string;
  formatList(
    items: readonly string[],
    options?: Intl.ListFormatOptions,
  ): string;
  formatDisplayName(
    code: string,
    options?: Intl.DisplayNamesOptions,
  ): string | undefined;
}

// English, and nothing to update, on a host without a locale service.
const defaultLocale = () => peekService('locale')?.current() || 'en';

const applyLocale = (locale: string) =>
  peekService('locale')?.apply?.(locale, textDirection(locale));

const interpolate = (
  template: string,
  params?: Record<string, string | number>,
): string =>
  params
    ? template.replace(/\{(\w+)\}/g, (match, name: string) =>
        params[name] === undefined ? match : String(params[name]),
      )
    : template;

const pluralCategory = (locale: string, count: number): string => {
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return new Intl.PluralRules('en').select(count);
  }
};

/**
 * Small i18n core in the shape of i18next / Flutter intl: locale fallback,
 * interpolation, plural categories, RTL detection and locale-aware formatting.
 * It is intentionally dependency-free; hosts report the locale and
 * accessibility scale.
 */
export function createI18n(options: I18nOptions = {}): I18n {
  const [locale, setLocaleSignal] = createSignal(
    options.locale ?? defaultLocale(),
  );
  const [fallbackLocale, setFallbackSignal] = createSignal(
    options.fallbackLocale ?? 'en',
  );
  const [messages, setMessagesSignal] = createSignal<MessageTable>({
    ...(options.messages ?? {}),
  });

  const lookup = (key: string, count?: number): string | undefined => {
    const candidates = [locale(), fallbackLocale()];
    for (const candidate of candidates) {
      const table = messages()[candidate];
      if (!table) continue;
      if (count !== undefined) {
        const category = pluralCategory(candidate, count);
        const plural =
          table[`${key}.${category}`] ??
          table[`${key}_${category}`] ??
          table[`${key}.other`] ??
          table[`${key}_other`];
        if (plural !== undefined) return plural;
      }
      if (table[key] !== undefined) return table[key];
    }
    return undefined;
  };

  const i18n: I18n = {
    locale,
    fallbackLocale,
    setLocale(next) {
      if (!next) return;
      setLocaleSignal(next);
      applyLocale(next);
    },
    setMessages(nextLocale, next) {
      setMessagesSignal((current) => ({
        ...current,
        [nextLocale]: { ...next },
      }));
    },
    message(key) {
      return lookup(key) ?? key;
    },
    t(key, params) {
      const count =
        typeof params?.count === 'number' ? params.count : undefined;
      return interpolate(lookup(key, count) ?? key, params);
    },
    dir: () => textDirection(locale()),
    textScale,
    setTextScale,
    highContrast,
    setHighContrast,
    formatNumber(value, formatOptions) {
      try {
        return new Intl.NumberFormat(locale(), formatOptions).format(value);
      } catch {
        return new Intl.NumberFormat('en', formatOptions).format(value);
      }
    },
    formatDate(value, formatOptions) {
      const date = value instanceof Date ? value : new Date(value);
      try {
        return new Intl.DateTimeFormat(locale(), formatOptions).format(date);
      } catch {
        return new Intl.DateTimeFormat('en', formatOptions).format(date);
      }
    },
    formatRelativeTime(value, unit = 'day', formatOptions) {
      try {
        return new Intl.RelativeTimeFormat(locale(), formatOptions).format(
          value,
          unit,
        );
      } catch {
        return new Intl.RelativeTimeFormat('en', formatOptions).format(
          value,
          unit,
        );
      }
    },
    formatList(items, formatOptions) {
      try {
        return new Intl.ListFormat(locale(), formatOptions).format(items);
      } catch {
        return new Intl.ListFormat('en', formatOptions).format(items);
      }
    },
    formatDisplayName(code, formatOptions) {
      try {
        return new Intl.DisplayNames(
          locale(),
          formatOptions ?? { type: 'region' },
        ).of(code);
      } catch {
        return undefined;
      }
    },
  };

  applyLocale(i18n.locale());
  return i18n;
}

let active: I18n | undefined;
// Stops the default instance following the host's locale.
let unfollow: (() => void) | undefined;

/** Install the application's locale and message tables. */
export function setupI18n(options: I18nOptions): I18n {
  // The app's own instance has the locale the app gave it.
  unfollow?.();
  unfollow = undefined;
  active = createI18n(options);
  return active;
}

// Created on first use so that importing the SDK never touches the host
// (its locale service) before the app asks for a translation. The default
// instance has the user's locale, so it follows the host's changes to it,
// from that first use until `setupI18n` replaces it.
const current = (): I18n => {
  if (active === undefined) {
    const instance = (active = createI18n());
    unfollow = peekService('locale')?.subscribe?.(() =>
      instance.setLocale(defaultLocale()),
    );
  }
  return active;
};

/** The active i18n instance. */
export function useI18n(): I18n {
  return current();
}

// Module-level conveniences so screens can call `t('save')` without threading
// an instance through props. They read the active instance's signals, so a
// `setupI18n` call re-renders translated screens.
export const locale = (): string => current().locale();
export const dir = (): TextDirection => current().dir();
export const t = (
  key: string,
  params?: Record<string, string | number>,
): string => current().t(key, params);
export const formatNumber = (
  value: number,
  options?: Intl.NumberFormatOptions,
): string => current().formatNumber(value, options);
export const formatDate = (
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
): string => current().formatDate(value, options);
export const formatRelativeTime = (
  value: number,
  unit?: Intl.RelativeTimeFormatUnit,
  options?: Intl.RelativeTimeFormatOptions,
): string => current().formatRelativeTime(value, unit, options);
export const formatList = (
  items: readonly string[],
  options?: Intl.ListFormatOptions,
): string => current().formatList(items, options);
export const formatDisplayName = (
  code: string,
  options?: Intl.DisplayNamesOptions,
): string | undefined => current().formatDisplayName(code, options);

/** Scale a design-token font size by the host accessibility scale. */
export const scaled = (value: number): number => value * current().textScale();
