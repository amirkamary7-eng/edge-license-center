/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Telegram WebApp Integration Foundation — Phase 1.8.3 (Phase A)
 *
 * Security invariants:
 * - Never trusts `initDataUnsafe` for authentication or authorization.
 * - Clearly separates genuine Telegram WebApp sessions from browser development
 *   and unauthenticated production browser contexts without introducing any
 *   authentication bypass.
 */

export const EDGE_CHROME_COLORS = {
  header: '#03060B',
  background: '#03060B',
  bottomBar: '#080E18',
} as const;

export const EDGE_CHROME_COLORS_BY_THEME = {
  dark: EDGE_CHROME_COLORS,
  light: {
    header: '#F5F7FB',
    background: '#F5F7FB',
    bottomBar: '#FFFFFF',
  },
} as const;

export interface TelegramSafeAreaInset {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface TelegramUnsafeUserPreview {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
  is_premium?: boolean;
}

export interface TelegramBackButton {
  isVisible?: boolean;
  show: () => void;
  hide: () => void;
  onClick: (cb: () => void) => void;
  offClick: (cb: () => void) => void;
}

export interface TelegramHapticFeedback {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

export interface TelegramWebAppLike {
  initData?: string;
  initDataUnsafe?: {
    start_param?: string;
    user?: TelegramUnsafeUserPreview;
  };
  platform?: string;
  version?: string;
  colorScheme?: 'light' | 'dark';
  viewportHeight?: number;
  viewportStableHeight?: number;
  isExpanded?: boolean;
  safeAreaInset?: TelegramSafeAreaInset;
  contentSafeAreaInset?: TelegramSafeAreaInset;
  themeParams?: Record<string, string>;
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  setBottomBarColor?: (color: string) => void;
  BackButton?: TelegramBackButton;
  HapticFeedback?: TelegramHapticFeedback;
  onEvent?: (eventType: string, cb: () => void) => void;
  offEvent?: (eventType: string, cb: () => void) => void;
  Serverless?: {
    call: (
      endpoint: string,
      payload: Record<string, unknown>,
      callback: (
        err: { message?: string; type?: string; parameters?: Record<string, unknown> } | null,
        result?: unknown
      ) => void
    ) => void;
  };
}

export type RuntimeEnvironmentMode =
  | 'telegram_webapp'
  | 'browser_development'
  | 'browser_unauthenticated';

export interface TelegramRuntimeSnapshot {
  mode: RuntimeEnvironmentMode;
  isTelegram: boolean;
  hasInitData: boolean;
  hasServerlessBridge: boolean;
  platform: string;
  version: string | null;
  startParam: string | null;
  /** Display-only hint before backend session resolves. NEVER used for auth. */
  displayUserHint: {
    firstName: string | null;
    lastName: string | null;
    username: string | null;
    languageCode: string | null;
    photoUrl: string | null;
    isPremium: boolean;
  };
}

export type HapticKind = 'selection' | 'light' | 'medium' | 'success' | 'warning' | 'error';

export function getTelegramWebApp(
  win: { Telegram?: { WebApp?: TelegramWebAppLike } } | undefined =
    typeof window !== 'undefined' ? (window as unknown as { Telegram?: { WebApp?: TelegramWebAppLike } }) : undefined
): TelegramWebAppLike | null {
  return win?.Telegram?.WebApp ?? null;
}

export function isLocalDevelopmentHost(
  loc: { hostname?: string } | undefined = typeof window !== 'undefined' ? window.location : undefined
): boolean {
  const host = (loc?.hostname ?? '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local');
}

export function detectTelegramRuntime(opts?: {
  webApp?: TelegramWebAppLike | null;
  isDevBuild?: boolean;
  hostname?: string;
  search?: string;
}): TelegramRuntimeSnapshot {
  const webApp = opts?.webApp !== undefined ? opts.webApp : getTelegramWebApp();
  const rawInitData = typeof webApp?.initData === 'string' ? webApp.initData.trim() : '';
  const hasInitData = rawInitData.length > 0;
  const hasServerlessBridge = typeof webApp?.Serverless?.call === 'function';

  // Genuine Telegram Mini App runtime requires both the WebApp object and signed initData.
  // A plain browser tab loading telegram-web-app.js still has empty initData and platform='unknown'.
  const isTelegram = Boolean(webApp && hasInitData);

  const isDevBuild =
    opts?.isDevBuild !== undefined
      ? opts.isDevBuild
      : typeof import.meta !== 'undefined' && Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

  const isDevHost =
    opts?.hostname !== undefined
      ? isLocalDevelopmentHost({ hostname: opts.hostname })
      : isLocalDevelopmentHost();

  const mode: RuntimeEnvironmentMode = isTelegram
    ? 'telegram_webapp'
    : isDevBuild || isDevHost
      ? 'browser_development'
      : 'browser_unauthenticated';

  // Read start_param from Telegram WebApp or URL query (tgWebAppStartParam / startapp) safely.
  let startParam: string | null =
    typeof webApp?.initDataUnsafe?.start_param === 'string' && webApp.initDataUnsafe.start_param.trim()
      ? webApp.initDataUnsafe.start_param.trim()
      : null;

  if (!startParam) {
    const rawSearch =
      opts?.search !== undefined
        ? opts.search
        : typeof window !== 'undefined'
          ? window.location.search
          : '';
    if (rawSearch) {
      const params = new URLSearchParams(rawSearch);
      const fromUrl = params.get('tgWebAppStartParam') ?? params.get('startapp');
      if (fromUrl && fromUrl.trim()) {
        startParam = fromUrl.trim();
      }
    }
  }

  const unsafeUser = isTelegram ? webApp?.initDataUnsafe?.user : undefined;
  const photoUrl =
    typeof unsafeUser?.photo_url === 'string' && unsafeUser.photo_url.startsWith('https://')
      ? unsafeUser.photo_url
      : null;

  return {
    mode,
    isTelegram,
    hasInitData,
    hasServerlessBridge,
    platform: typeof webApp?.platform === 'string' && webApp.platform ? webApp.platform : 'web',
    version: typeof webApp?.version === 'string' && webApp.version ? webApp.version : null,
    startParam,
    displayUserHint: {
      firstName:
        typeof unsafeUser?.first_name === 'string' && unsafeUser.first_name.trim()
          ? unsafeUser.first_name.trim()
          : null,
      lastName:
        typeof unsafeUser?.last_name === 'string' && unsafeUser.last_name.trim()
          ? unsafeUser.last_name.trim()
          : null,
      username:
        typeof unsafeUser?.username === 'string' && unsafeUser.username.trim()
          ? unsafeUser.username.trim()
          : null,
      languageCode:
        typeof unsafeUser?.language_code === 'string' && unsafeUser.language_code.trim()
          ? unsafeUser.language_code.trim()
          : null,
      photoUrl,
      isPremium: Boolean(unsafeUser?.is_premium),
    },
  };
}

function safePixel(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

export function syncViewportAndSafeAreas(
  webApp: TelegramWebAppLike | null,
  rootStyle?: { setProperty: (name: string, value: string) => void } | null
): void {
  const style =
    rootStyle !== undefined
      ? rootStyle
      : typeof document !== 'undefined'
        ? document.documentElement.style
        : null;
  if (!style || !webApp) return;

  const stableHeight = safePixel(webApp.viewportStableHeight ?? webApp.viewportHeight);
  if (stableHeight > 0) {
    style.setProperty('--edge-viewport-height', `${stableHeight}px`);
  }

  const top = Math.max(
    safePixel(webApp.safeAreaInset?.top),
    safePixel(webApp.contentSafeAreaInset?.top)
  );
  const bottom = Math.max(
    safePixel(webApp.safeAreaInset?.bottom),
    safePixel(webApp.contentSafeAreaInset?.bottom)
  );
  const left = Math.max(
    safePixel(webApp.safeAreaInset?.left),
    safePixel(webApp.contentSafeAreaInset?.left)
  );
  const right = Math.max(
    safePixel(webApp.safeAreaInset?.right),
    safePixel(webApp.contentSafeAreaInset?.right)
  );

  if (top > 0) style.setProperty('--edge-safe-top', `${top}px`);
  if (bottom > 0) style.setProperty('--edge-safe-bottom', `${bottom}px`);
  if (left > 0) style.setProperty('--edge-safe-start', `${left}px`);
  if (right > 0) style.setProperty('--edge-safe-end', `${right}px`);
}

export function syncTelegramThemeColors(
  theme: 'dark' | 'light',
  webApp: TelegramWebAppLike | null = getTelegramWebApp()
): void {
  if (!webApp) return;
  const palette = EDGE_CHROME_COLORS_BY_THEME[theme];
  try {
    webApp.setHeaderColor?.(palette.header);
  } catch {
    // Supported in Telegram WebApp 6.1+
  }
  try {
    webApp.setBackgroundColor?.(palette.background);
  } catch {
    // Supported in Telegram WebApp 6.1+
  }
  try {
    webApp.setBottomBarColor?.(palette.bottomBar);
  } catch {
    // Supported in Telegram WebApp 7.10+
  }
}

/**
 * Initializes the Telegram WebApp bridge cleanly:
 * - ready(), expand()
 * - EDGE Obsidian header/background/bottomBar colors
 * - Viewport & safe-area custom property listeners
 * Returns a teardown callback to remove listeners on unmount.
 */
export function initTelegramWebApp(opts?: {
  webApp?: TelegramWebAppLike | null;
  rootStyle?: { setProperty: (name: string, value: string) => void } | null;
}): () => void {
  const webApp = opts?.webApp !== undefined ? opts.webApp : getTelegramWebApp();
  if (!webApp) return () => {};

  try {
    webApp.ready?.();
  } catch {
    // Graceful no-op on older clients
  }

  try {
    webApp.expand?.();
  } catch {
    // Graceful no-op
  }

  syncTelegramThemeColors('dark', webApp);

  const handleViewportChange = () => {
    syncViewportAndSafeAreas(webApp, opts?.rootStyle);
  };

  handleViewportChange();

  try {
    webApp.onEvent?.('viewportChanged', handleViewportChange);
    webApp.onEvent?.('safeAreaChanged', handleViewportChange);
    webApp.onEvent?.('contentSafeAreaChanged', handleViewportChange);
  } catch {
    // Ignore if event subscription is unsupported
  }

  return () => {
    try {
      webApp.offEvent?.('viewportChanged', handleViewportChange);
      webApp.offEvent?.('safeAreaChanged', handleViewportChange);
      webApp.offEvent?.('contentSafeAreaChanged', handleViewportChange);
    } catch {
      // Ignore teardown errors
    }
  };
}

/**
 * Binds Telegram native BackButton visibility & handler.
 * Root tabs MUST pass `visible: false`; secondary routes pass `visible: true`.
 */
export function syncTelegramBackButton(
  visible: boolean,
  onBack: () => void,
  webApp: TelegramWebAppLike | null = getTelegramWebApp()
): () => void {
  const backButton = webApp?.BackButton;
  if (!backButton) return () => {};

  try {
    if (visible) {
      backButton.onClick(onBack);
      backButton.show();
    } else {
      backButton.offClick(onBack);
      backButton.hide();
    }
  } catch {
    // Ignore unsupported WebApp versions
  }

  return () => {
    try {
      backButton.offClick(onBack);
    } catch {
      // Ignore cleanup errors
    }
  };
}

export function triggerHaptic(
  kind: HapticKind,
  webApp: TelegramWebAppLike | null = getTelegramWebApp()
): boolean {
  const haptic = webApp?.HapticFeedback;
  if (!haptic) return false;

  try {
    switch (kind) {
      case 'selection':
        haptic.selectionChanged?.();
        return typeof haptic.selectionChanged === 'function';
      case 'light':
      case 'medium':
        haptic.impactOccurred?.(kind);
        return typeof haptic.impactOccurred === 'function';
      case 'success':
      case 'warning':
      case 'error':
        haptic.notificationOccurred?.(kind);
        return typeof haptic.notificationOccurred === 'function';
    }
  } catch {
    return false;
  }
}

export function closeTelegramMiniApp(
  webApp: TelegramWebAppLike | null = getTelegramWebApp()
): boolean {
  if (typeof webApp?.close !== 'function') return false;
  try {
    webApp.close();
    return true;
  } catch {
    return false;
  }
}
