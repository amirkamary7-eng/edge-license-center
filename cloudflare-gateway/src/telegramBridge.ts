import type {
  GatewayClientRequestBody,
  GatewayConfig,
  TelegramBackendBridge,
  TelegramBackendBridgeResult,
  VerifiedDeviceAuth,
} from './types';

/**
 * Default Phase 1.7.0 fail-closed bridge.
 *
 * Never fakes Telegram connectivity, never forges initData, and never pretends
 * to activate a subscription or issue a license.
 */
export class UnverifiedTelegramBridge implements TelegramBackendBridge {
  public readonly mode = 'unverified' as const;

  async forward(_params: {
    requestId: string;
    auth: VerifiedDeviceAuth;
    body: GatewayClientRequestBody;
  }): Promise<TelegramBackendBridgeResult> {
    return {
      connected: false,
      mode: 'unverified',
      statusCode: 503,
      code: 'TELEGRAM_BACKEND_UNVERIFIED',
      message:
        'Telegram Serverless backend connectivity is not yet verified. Commercial license operations are disabled in Phase 1.7.0.',
    };
  }
}

export function createTelegramBridge(config: GatewayConfig): TelegramBackendBridge {
  // In Phase 1.7.0, commercial operations remain disabled and no verified
  // Worker -> Telegram Serverless Backend RPC route is enabled yet.
  if (
    config.telegramConnectivityStatus !== 'verified' ||
    !config.commercialOperationsEnabled
  ) {
    return new UnverifiedTelegramBridge();
  }

  // Defensive fail-closed guard until a separately approved Phase enables real forwarding.
  return new UnverifiedTelegramBridge();
}
