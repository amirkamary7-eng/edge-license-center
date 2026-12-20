/**
 * Canonical Read Endpoint: `getCommercialConfig` (`tgcloud/endpoints/getCommercialConfig.js`)
 * Phase 57.2.3 — DRY_RUN Only / Fail-Closed / Zero Secret Exposure
 */
import { createGetCommercialConfigHandler } from '../lib/commercialReadApis.js';

export { createGetCommercialConfigHandler };
export default createGetCommercialConfigHandler();
