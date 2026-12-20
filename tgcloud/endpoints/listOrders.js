/**
 * Canonical Read Endpoint: `listOrders` (`tgcloud/endpoints/listOrders.js`)
 * Phase 57.2.3 — Strictly Scoped to Verified Telegram initData User
 */
import { createListOrdersHandler } from '../lib/commercialReadApis.js';

export { createListOrdersHandler };
export default createListOrdersHandler();
