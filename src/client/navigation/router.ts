/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Navigation History Stack & Namespace-Separated Deep-Link Router — Phase 1.8.3 (Phase A)
 *
 * Security & Protocol Invariants:
 * - Trial Handoff (`64-char Base64URL` 48-byte token) and Account Pairing (`pair_<token>`)
 *   are strictly isolated namespaces and can NEVER collide or be misrouted into each other.
 * - Root tabs (`stack.length === 0`) hide Telegram `BackButton`.
 * - Secondary routes (`stack.length > 0`) show Telegram `BackButton` and pop cleanly.
 */

export type PrimaryTab = 'home' | 'subscription' | 'devices' | 'support' | 'account';

export const PRIMARY_TABS: readonly PrimaryTab[] = [
  'home',
  'subscription',
  'devices',
  'support',
  'account',
] as const;

export type SecondaryRoute =
  | { id: 'orders'; orderCode?: string }
  | { id: 'checkout'; planCode?: string }
  | { id: 'device_detail'; deviceId?: string }
  | { id: 'ticket_create' }
  | { id: 'ticket_detail'; ticketCode?: string }
  | { id: 'trial_handoff'; token?: string }
  | { id: 'account_pairing'; token?: string }
  | { id: 'notifications' }
  | { id: 'settings' }
  | { id: 'owner' };

export type DeepLinkIntent =
  | { namespace: 'trial'; token: string }
  | { namespace: 'pairing'; token: string }
  | { namespace: 'plan'; planCode: 'EDGE_1M' | 'EDGE_3M' | 'EDGE_6M' | 'EDGE_12M' }
  | { namespace: 'order'; orderCode: string }
  | { namespace: 'support' }
  | { namespace: 'none' };

export interface NavigationState {
  activeTab: PrimaryTab;
  stack: readonly SecondaryRoute[];
  initialDeepLink: DeepLinkIntent;
}

export type NavigationAction =
  | { type: 'SELECT_TAB'; tab: PrimaryTab }
  | { type: 'PUSH_ROUTE'; route: SecondaryRoute }
  | { type: 'POP_ROUTE' }
  | { type: 'RESET_TO_TAB'; tab: PrimaryTab }
  | { type: 'APPLY_DEEP_LINK'; intent: DeepLinkIntent };

const TRIAL_HANDOFF_TOKEN_RE = /^[A-Za-z0-9_-]{64}$/;
const PAIRING_DEEP_LINK_RE = /^pair_([A-Za-z0-9_-]{16,64})$/;
const PLAN_DEEP_LINK_RE = /^plan_(EDGE_1M|EDGE_3M|EDGE_6M|EDGE_12M)$/;
const ORDER_DEEP_LINK_RE = /^order_([A-Z0-9-]{4,40})$/;

/**
 * Parses Telegram `start_param` into a strictly separated namespace.
 * Never allows a `pair_` token to match `trial` or vice versa.
 */
export function parseStartParam(raw: string | null | undefined): DeepLinkIntent {
  if (typeof raw !== 'string') return { namespace: 'none' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return { namespace: 'none' };

  // 1. Account Pairing namespace (`pair_<token>`) — explicitly checked BEFORE Trial
  //    so even a 64-character string starting with `pair_` can never be misclassified as Trial.
  const pairingMatch = PAIRING_DEEP_LINK_RE.exec(trimmed);
  if (pairingMatch) {
    return { namespace: 'pairing', token: pairingMatch[1] };
  }
  if (trimmed.startsWith('pair_')) {
    // Reject malformed pairing tokens fail-closed; never fall through to Trial
    return { namespace: 'none' };
  }

  // 2. Plan namespace (`plan_EDGE_*`)
  const planMatch = PLAN_DEEP_LINK_RE.exec(trimmed);
  if (planMatch) {
    return {
      namespace: 'plan',
      planCode: planMatch[1] as 'EDGE_1M' | 'EDGE_3M' | 'EDGE_6M' | 'EDGE_12M',
    };
  }

  // 3. Order namespace (`order_<CODE>`)
  const orderMatch = ORDER_DEEP_LINK_RE.exec(trimmed);
  if (orderMatch) {
    return { namespace: 'order', orderCode: orderMatch[1] };
  }

  // 4. Support namespace
  if (trimmed === 'support') {
    return { namespace: 'support' };
  }

  // 5. Phase 1.7.1 Trial Handoff namespace (exact 48-byte / 64-char Base64URL token)
  if (TRIAL_HANDOFF_TOKEN_RE.test(trimmed)) {
    return { namespace: 'trial', token: trimmed };
  }

  return { namespace: 'none' };
}

export function createInitialNavigationState(startParam?: string | null): NavigationState {
  const intent = parseStartParam(startParam);
  const base: NavigationState = {
    activeTab: 'home',
    stack: [],
    initialDeepLink: intent,
  };
  return applyDeepLinkToState(base, intent);
}

function applyDeepLinkToState(state: NavigationState, intent: DeepLinkIntent): NavigationState {
  switch (intent.namespace) {
    case 'trial':
      return {
        ...state,
        activeTab: 'home',
        stack: [{ id: 'trial_handoff', token: intent.token }],
      };
    case 'pairing':
      return {
        ...state,
        activeTab: 'devices',
        stack: [{ id: 'account_pairing', token: intent.token }],
      };
    case 'plan':
      return {
        ...state,
        activeTab: 'subscription',
        stack: [],
      };
    case 'order':
      return {
        ...state,
        activeTab: 'subscription',
        stack: [{ id: 'orders', orderCode: intent.orderCode }],
      };
    case 'support':
      return {
        ...state,
        activeTab: 'support',
        stack: [],
      };
    case 'none':
      return state;
  }
}

export function navigationReducer(
  state: NavigationState,
  action: NavigationAction
): NavigationState {
  switch (action.type) {
    case 'SELECT_TAB':
    case 'RESET_TO_TAB':
      return {
        ...state,
        activeTab: action.tab,
        stack: [],
      };
    case 'PUSH_ROUTE': {
      const top = state.stack[state.stack.length - 1];
      if (top && top.id === action.route.id && JSON.stringify(top) === JSON.stringify(action.route)) {
        return state;
      }
      return {
        ...state,
        stack: [...state.stack, action.route],
      };
    }
    case 'POP_ROUTE':
      if (state.stack.length === 0) return state;
      return {
        ...state,
        stack: state.stack.slice(0, -1),
      };
    case 'APPLY_DEEP_LINK':
      return applyDeepLinkToState(
        { ...state, initialDeepLink: action.intent },
        action.intent
      );
  }
}

export function getActiveSecondaryRoute(state: NavigationState): SecondaryRoute | null {
  return state.stack.length > 0 ? state.stack[state.stack.length - 1] : null;
}

export function shouldShowBackButton(state: NavigationState): boolean {
  return state.stack.length > 0;
}
