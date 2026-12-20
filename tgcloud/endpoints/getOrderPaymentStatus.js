/**
 * Canonical Read Endpoint: `getOrderPaymentStatus` (`tgcloud/endpoints/getOrderPaymentStatus.js`)
 * Phase 57.2.3 — Strictly Scoped Payment Verification Status (No License Issuance)
 */
import { createGetOrderPaymentStatusHandler } from '../lib/commercialReadApis.js';

export { createGetOrderPaymentStatusHandler };
export default createGetOrderPaymentStatusHandler();
