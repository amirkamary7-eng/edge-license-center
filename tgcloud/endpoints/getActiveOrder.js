/**
 * Canonical Read Endpoint: `getActiveOrder` (`tgcloud/endpoints/getActiveOrder.js`)
 * Phase 57.2.3 — Strictly Scoped to Verified Telegram initData User
 */
import { createGetActiveOrderHandler } from '../lib/commercialReadApis.js';

export { createGetActiveOrderHandler };
export default createGetActiveOrderHandler();
