/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Theme Mode Manager — Dark (Obsidian Glass) / Light / System
 */

import type { MinimalStorage } from '../i18n/locale';
import {
  getTelegramWebApp,
  syncTelegramThemeColors,
  type TelegramWebAppLike,
} from '../telegram/webAppBridge';

export type ThemeMode = 'dark' | 'light' | 'system';
export type EffectiveTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'edge_license_center_theme';
export const DEFAULT_THEME_MODE: ThemeMode = 'dark';

function resolveStorage(customStorage?: MinimalStorage | null): MinimalStorage | null {
  if (customStorage !== undefined) return customStorage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system';
}

export function readStoredThemeMode(customStorage?: MinimalStorage | null): ThemeMode {
  const storage = resolveStorage(customStorage);
  if (!storage) return DEFAULT_THEME_MODE;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(raw) ? raw : DEFAULT_THEME_MODE;
  } catch {
    return DEFAULT_THEME_MODE;
  }
}

export function persistThemeMode(
  mode: ThemeMode,
  customStorage?: MinimalStorage | null
): boolean {
  const storage = resolveStorage(customStorage);
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

export function resolveEffectiveTheme(
  mode: ThemeMode,
  opts?: {
    webApp?: TelegramWebAppLike | null;
    prefersLight?: boolean;
  }
): EffectiveTheme {
  if (mode === 'dark' || mode === 'light') return mode;

  const webApp = opts?.webApp !== undefined ? opts.webApp : getTelegramWebApp();
  if (webApp?.colorScheme === 'light' || webApp?.colorScheme === 'dark') {
    return webApp.colorScheme;
  }

  if (typeof opts?.prefersLight === 'boolean') {
    return opts.prefersLight ? 'light' : 'dark';
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(prefers-color-scheme: light)').matches) {
        return 'light';
      }
    } catch {
      // Ignore matchMedia failures
    }
  }

  // Obsidian Glass is the canonical default when no system light preference exists
  return 'dark';
}

export function applyDocumentTheme(
  mode: ThemeMode,
  opts?: {
    doc?: {
      documentElement: {
        classList?: {
          toggle: (token: string, force?: boolean) => void;
        };
        dataset?: Record<string, string | undefined>;
      };
    } | null;
    webApp?: TelegramWebAppLike | null;
    prefersLight?: boolean;
  }
): EffectiveTheme {
  const effective = resolveEffectiveTheme(mode, {
    webApp: opts?.webApp,
    prefersLight: opts?.prefersLight,
  });

  const doc = opts?.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  if (doc?.documentElement) {
    doc.documentElement.classList?.toggle('dark', effective === 'dark');
    if (doc.documentElement.dataset) {
      doc.documentElement.dataset.theme = effective;
      doc.documentElement.dataset.themeMode = mode;
    }
  }

  syncTelegramThemeColors(effective, opts?.webApp);
  return effective;
}

export function selectAndPersistTheme(
  mode: ThemeMode,
  opts?: {
    storage?: MinimalStorage | null;
    doc?: {
      documentElement: {
        classList?: {
          toggle: (token: string, force?: boolean) => void;
        };
        dataset?: Record<string, string | undefined>;
      };
    } | null;
    webApp?: TelegramWebAppLike | null;
    prefersLight?: boolean;
  }
): { mode: ThemeMode; effective: EffectiveTheme; persisted: boolean } {
  const persisted = persistThemeMode(mode, opts?.storage);
  const effective = applyDocumentTheme(mode, {
    doc: opts?.doc,
    webApp: opts?.webApp,
    prefersLight: opts?.prefersLight,
  });
  return { mode, effective, persisted };
}
