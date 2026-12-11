/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * React Navigation Hook + Telegram BackButton Synchronization — Phase 1.8.3 (Phase A)
 */

import { useCallback, useEffect, useReducer } from 'react';
import {
  syncTelegramBackButton,
  triggerHaptic,
  type TelegramWebAppLike,
} from '../telegram/webAppBridge';
import {
  createInitialNavigationState,
  getActiveSecondaryRoute,
  navigationReducer,
  shouldShowBackButton,
  type PrimaryTab,
  type SecondaryRoute,
} from './router';

export function useNavigation(opts?: {
  initialStartParam?: string | null;
  webApp?: TelegramWebAppLike | null;
  backButtonDisabled?: boolean;
}) {
  const [state, dispatch] = useReducer(
    navigationReducer,
    opts?.initialStartParam,
    createInitialNavigationState
  );

  const activeSecondary = getActiveSecondaryRoute(state);
  const canGoBack = shouldShowBackButton(state);
  const showNativeBack = canGoBack && !opts?.backButtonDisabled;

  const selectTab = useCallback(
    (tab: PrimaryTab) => {
      if (state.activeTab !== tab || state.stack.length > 0) {
        triggerHaptic('selection', opts?.webApp);
      }
      dispatch({ type: 'SELECT_TAB', tab });
    },
    [state.activeTab, state.stack.length, opts?.webApp]
  );

  const pushRoute = useCallback(
    (route: SecondaryRoute) => {
      triggerHaptic('light', opts?.webApp);
      dispatch({ type: 'PUSH_ROUTE', route });
    },
    [opts?.webApp]
  );

  const goBack = useCallback(() => {
    if (state.stack.length === 0) return;
    triggerHaptic('light', opts?.webApp);
    dispatch({ type: 'POP_ROUTE' });
  }, [state.stack.length, opts?.webApp]);

  useEffect(() => {
    return syncTelegramBackButton(showNativeBack, goBack, opts?.webApp);
  }, [showNativeBack, goBack, opts?.webApp]);

  return {
    state,
    activeTab: state.activeTab,
    activeSecondary,
    canGoBack,
    initialDeepLink: state.initialDeepLink,
    selectTab,
    pushRoute,
    goBack,
  };
}
