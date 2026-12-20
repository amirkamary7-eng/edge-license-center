/**
 * Canonical Read Endpoint: `getOrder` (`tgcloud/endpoints/getOrder.js`)
 * Phase 57.2.3 — Strictly Scoped to Verified Telegram initData User
 */
import { createGetOrderHandler } from '../lib/commercialReadApis.js';

export { createGetOrderHandler };
export default createGetOrderHandler();
