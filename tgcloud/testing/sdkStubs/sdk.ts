/**
 * Strict test stub for `'sdk'` subpath.
 * Exposes ONLY exports verified in existing Trial endpoints (`db`, `kv`, `EndpointError`).
 * Does NOT alias `tasks`, `fetch`, or `sdk/db` query primitives.
 */
export { db, kv, EndpointError } from '../tgcloudSqliteRuntime.js';
