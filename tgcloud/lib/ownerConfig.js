/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Immutable Backend Owner Identity Configuration (`tgcloud/lib/ownerConfig.js`)
 *
 * Security Invariant (Phase 1.7.1 Step 1.2.8 — Owner ID Configuration):
 * - Configured with the owner-confirmed numeric Telegram User ID (a public 4..20 digit
 *   account identifier, NOT a secret or bot token).
 * - Because this binding is an immutable `const` with no runtime setter, untrusted
 *   callers and runtime inputs cannot alter the backend owner identity.
 * - Authenticated strictly on the backend against platform-verified `ctx.initData.user.id`.
 * - Never imported or exposed by public endpoints (`activateTrial.js`).
 */
export const ConfiguredBackendOwnerTelegramId = "831704732";
