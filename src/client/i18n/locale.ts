/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Localization Utilities, First-Launch Detection, RTL/LTR Management & Formatting
 * Phase 1.8.3 / 1.8.3.1 (Phase A)
 *
 * First-launch policy:
 * - Never silently choose a locale on first launch when no valid stored locale exists.
 * - `readStoredLocale()` returns `null` when storage is empty, invalid, or unavailable,
 *   prompting the explicit English / فارسی selector.
 * - Once selected, persist the locale and apply `lang` + `dir` (`en` -> `ltr`, `fa` -> `rtl`).
 */

export type AppLocale = 'fa' | 'en';
export type TextDirection = 'rtl' | 'ltr';

export const DEFAULT_LOCALE: AppLocale = 'fa';
export const LOCALE_STORAGE_KEY = 'edge_license_center_locale';

export interface MinimalStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export function isSupportedLocale(value: unknown): value is AppLocale {
  return value === 'fa' || value === 'en';
}

export function getDirection(locale: AppLocale): TextDirection {
  return locale === 'fa' ? 'rtl' : 'ltr';
}

/**
 * Reads a valid persisted locale from storage.
 * Returns `null` if no locale is stored, the stored value is invalid, or storage is unavailable.
 */
export function readStoredLocale(
  storage?: MinimalStorage | null
): AppLocale | null {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return null;
  try {
    const saved = target.getItem(LOCALE_STORAGE_KEY);
    return isSupportedLocale(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function shouldShowLanguageOnboarding(
  storage?: MinimalStorage | null
): boolean {
  return readStoredLocale(storage) === null;
}

export function loadPersistedLocale(
  storage?: MinimalStorage | null
): AppLocale {
  return readStoredLocale(storage) ?? DEFAULT_LOCALE;
}

export function persistLocale(
  locale: AppLocale,
  storage?: MinimalStorage | null
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return false;
  try {
    target.setItem(LOCALE_STORAGE_KEY, locale);
    return true;
  } catch {
    return false;
  }
}

export function applyDocumentLocale(
  locale: AppLocale,
  doc?: { documentElement: { lang: string; dir: string } } | null
): void {
  const target =
    doc !== undefined
      ? doc
      : typeof document !== 'undefined'
        ? document
        : null;
  if (!target) return;
  target.documentElement.lang = locale;
  target.documentElement.dir = getDirection(locale);
}

/**
 * Atomically persists a user-chosen locale and applies its `lang` + `dir` to the document.
 */
export function selectAndPersistLocale(
  locale: AppLocale,
  opts?: {
    storage?: MinimalStorage | null;
    doc?: { documentElement: { lang: string; dir: string } } | null;
  }
): { locale: AppLocale; dir: TextDirection; persisted: boolean } {
  const persisted = persistLocale(locale, opts?.storage);
  applyDocumentLocale(locale, opts?.doc);
  return {
    locale,
    dir: getDirection(locale),
    persisted,
  };
}

export function formatLocalizedNumber(value: number, locale: AppLocale): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US').format(value);
}

export function formatLocalizedDate(
  isoOrDate: string | Date,
  locale: AppLocale,
  opts?: { includeTime?: boolean }
): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return String(isoOrDate);

  const intlLocale = locale === 'fa' ? 'fa-IR' : 'en-US';
  return new Intl.DateTimeFormat(intlLocale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(opts?.includeTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

/**
 * Formats USD/USDC commercial pricing in unambiguous BiDi-safe Latin numerals.
 */
export function formatUsdcDisplay(usdDisplay: string): string {
  const clean = usdDisplay.trim().replace(/^\$/, '');
  return `$${clean} USDC`;
}
