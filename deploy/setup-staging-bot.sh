#!/usr/bin/env bash
# ============================================================================
# EDGE LICENSE CENTER — Isolated Staging Bot Setup Helper
# Usage (provide values strictly via runtime shell environment, never commit):
#   TELEGRAM_BOT_TOKEN="..." \
#   EXPECTED_STAGING_BOT_USERNAME="MyStagingBot" \
#   EXPECTED_STAGING_BOT_ID="1234567890" \
#   TELEGRAM_WEBHOOK_SECRET="..." \
#   STAGING_APP_URL="https://staging.edge-license.example.com" \
#   bash deploy/setup-staging-bot.sh
# ============================================================================
set -euo pipefail

require_non_empty() {
  local name="$1"
  local val="${!name:-}"
  if [[ -z "${val//[[:space:]]/}" ]]; then
    echo "ERROR: ${name} must be provided and non-empty in runtime environment." >&2
    exit 1
  fi
}

require_non_empty "TELEGRAM_BOT_TOKEN"
require_non_empty "EXPECTED_STAGING_BOT_USERNAME"
require_non_empty "EXPECTED_STAGING_BOT_ID"
require_non_empty "TELEGRAM_WEBHOOK_SECRET"
require_non_empty "STAGING_APP_URL"

EXPECTED_USERNAME_CLEAN="${EXPECTED_STAGING_BOT_USERNAME#@}"
if [[ -z "${EXPECTED_USERNAME_CLEAN}" || "${EXPECTED_USERNAME_CLEAN}" =~ [[:space:]] ]]; then
  echo "ERROR: EXPECTED_STAGING_BOT_USERNAME is invalid." >&2
  exit 1
fi

if [[ ! "${EXPECTED_STAGING_BOT_ID}" =~ ^[0-9]{4,20}$ ]]; then
  echo "ERROR: EXPECTED_STAGING_BOT_ID must be a numeric Telegram bot ID (4..20 digits)." >&2
  exit 1
fi

if [[ "${EXPECTED_USERNAME_CLEAN,,}" == "edge_licencebot" ]]; then
  echo "ERROR: Production bot username is strictly forbidden in Staging setup." >&2
  exit 1
fi

if [[ "${STAGING_APP_URL}" != https://* ]]; then
  echo "ERROR: STAGING_APP_URL must use HTTPS for Telegram Webhook & Mini App." >&2
  exit 1
fi

TELEGRAM_API_ORIGIN="${TELEGRAM_API_BASE_URL:-https://api.telegram.org}"
TELEGRAM_API_ORIGIN="${TELEGRAM_API_ORIGIN%/}"
WEBHOOK_URL="${STAGING_APP_URL%/}/api/v1/bot/v2/webhook"
API_BASE="${TELEGRAM_API_ORIGIN}/bot${TELEGRAM_BOT_TOKEN}"

tg_call() {
  local method="$1"
  local payload="${2:-}"
  local response=""
  if [[ -n "${payload}" ]]; then
    response="$(curl -fsS --max-time 15 -X POST "${API_BASE}/${method}" -H "Content-Type: application/json" -d "${payload}" 2>/dev/null || true)"
  else
    response="$(curl -fsS --max-time 15 "${API_BASE}/${method}" 2>/dev/null || true)"
  fi
  printf '%s' "${response}"
}

assert_tg_ok() {
  local method="$1"
  local response="$2"
  local ok_check
  ok_check="$(
    printf '%s' "${response}" | node --input-type=module -e '
      import fs from "fs";
      try {
        const raw = fs.readFileSync(0, "utf8");
        const parsed = JSON.parse(raw);
        process.stdout.write(parsed && parsed.ok === true ? "OK" : "FAIL");
      } catch {
        process.stdout.write("FAIL");
      }
    '
  )"
  if [[ "${ok_check}" != "OK" ]]; then
    echo "ERROR: Telegram Bot API call '${method}' failed (response sanitized; credentials never logged)." >&2
    exit 1
  fi
}

echo "[1/4] Verifying Staging bot identity (getMe)..."
GET_ME_RESPONSE="$(tg_call "getMe")"
if [[ -z "${GET_ME_RESPONSE}" ]]; then
  echo "ERROR: getMe returned an empty or failed response. Aborting before any mutating API call." >&2
  exit 1
fi

IDENTITY_CHECK_OUTPUT="$(
  EXPECTED_USERNAME="${EXPECTED_USERNAME_CLEAN}" \
  EXPECTED_ID="${EXPECTED_STAGING_BOT_ID}" \
  node --input-type=module -e '
    import fs from "fs";
    const expectedUsername = process.env.EXPECTED_USERNAME || "";
    const expectedId = process.env.EXPECTED_ID || "";
    let data;
    try {
      data = JSON.parse(fs.readFileSync(0, "utf8"));
    } catch {
      console.error("ERROR: getMe returned invalid JSON. Aborting before any mutating API call.");
      process.exit(1);
    }

    if (!data || data.ok !== true || !data.result || typeof data.result !== "object") {
      console.error("ERROR: getMe response rejected (ok !== true or missing result). Aborting before any mutating API call.");
      process.exit(1);
    }

    const res = data.result;
    if (res.is_bot !== true) {
      console.error("ERROR: getMe identity is not a bot account. Aborting.");
      process.exit(1);
    }

    const actualId = res.id !== undefined && res.id !== null ? String(res.id).trim() : "";
    const actualUsername = typeof res.username === "string" ? res.username.trim() : "";

    if (!/^\d{4,20}$/.test(actualId) || !actualUsername) {
      console.error("ERROR: getMe response missing valid bot id or username. Aborting.");
      process.exit(1);
    }

    if (actualUsername.toLowerCase() === "edge_licencebot") {
      console.error("ERROR: Refusing to configure Production bot in Staging setup.");
      process.exit(1);
    }

    if (actualUsername !== expectedUsername) {
      console.error("ERROR: Bot username returned by getMe does not match EXPECTED_STAGING_BOT_USERNAME.");
      process.exit(1);
    }

    if (actualId !== expectedId) {
      console.error("ERROR: Bot numeric ID returned by getMe does not match EXPECTED_STAGING_BOT_ID.");
      process.exit(1);
    }

    process.stdout.write(`${actualUsername}\n${actualId}`);
  ' <<< "${GET_ME_RESPONSE}"
)" || {
  echo "ERROR: Bot identity verification failed. Zero mutating API calls were executed." >&2
  exit 1
}

ACTUAL_BOT_USERNAME="$(printf '%s\n' "${IDENTITY_CHECK_OUTPUT}" | sed -n '1p')"
ACTUAL_BOT_ID="$(printf '%s\n' "${IDENTITY_CHECK_OUTPUT}" | sed -n '2p')"

if [[ -z "${ACTUAL_BOT_USERNAME}" || -z "${ACTUAL_BOT_ID}" ]]; then
  echo "ERROR: Verified bot identity output missing. Aborting." >&2
  exit 1
fi

echo "[2/4] Verified Staging bot @${ACTUAL_BOT_USERNAME} (id: ${ACTUAL_BOT_ID}). Registering webhook..."
WEBHOOK_PAYLOAD="$(
  WEBHOOK_URL_VAL="${WEBHOOK_URL}" \
  WEBHOOK_SECRET_VAL="${TELEGRAM_WEBHOOK_SECRET}" \
  node --input-type=module -e '
    process.stdout.write(JSON.stringify({
      url: process.env.WEBHOOK_URL_VAL,
      secret_token: process.env.WEBHOOK_SECRET_VAL,
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    }));
  '
)"
WEBHOOK_RES="$(tg_call "setWebhook" "${WEBHOOK_PAYLOAD}")"
assert_tg_ok "setWebhook" "${WEBHOOK_RES}"

echo "[3/4] Setting bot slash commands..."
COMMANDS_RES="$(tg_call "setMyCommands" '{
  "commands": [
    {"command": "start", "description": "شروع و منوی اصلی EDGE"},
    {"command": "plans", "description": "مشاهده پلن‌های اشتراک EDGE"},
    {"command": "buy", "description": "خرید اشتراک جدید"},
    {"command": "renew", "description": "تمدید اشتراک فعلی"},
    {"command": "upgrade", "description": "ارتقای پلن اشتراک"},
    {"command": "tx", "description": "ثبت هش تراکنش Polygon USDC"},
    {"command": "status", "description": "وضعیت سفارش‌ها و پرداخت‌ها"},
    {"command": "license", "description": "مشاهده کلیدهای لایسنس فعال"},
    {"command": "profile", "description": "پروفایل کاربری و نقش"},
    {"command": "support", "description": "راهنمای پشتیبانی"},
    {"command": "ticket", "description": "ثبت تیکت پشتیبانی"}
  ]
}')"
assert_tg_ok "setMyCommands" "${COMMANDS_RES}"

echo "[4/4] Setting Mini App menu button..."
MENU_PAYLOAD="$(
  STAGING_URL_VAL="${STAGING_APP_URL%/}" \
  node --input-type=module -e '
    process.stdout.write(JSON.stringify({
      menu_button: {
        type: "web_app",
        text: "EDGE Panel",
        web_app: { url: process.env.STAGING_URL_VAL },
      },
    }));
  '
)"
MENU_RES="$(tg_call "setChatMenuButton" "${MENU_PAYLOAD}")"
assert_tg_ok "setChatMenuButton" "${MENU_RES}"

echo "Staging @${ACTUAL_BOT_USERNAME} (id: ${ACTUAL_BOT_ID}) webhook & Mini App configured successfully (no secrets written to disk)."
