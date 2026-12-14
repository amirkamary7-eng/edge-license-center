/**
 * Strict test stub for `'sdk/db'` subpath.
 * Exposes schema & query builder primitives only (never `db`, `kv`, `tasks`, or `fetch`).
 */
export {
  table,
  sqliteTable,
  integer,
  text,
  unique,
  uniqueIndex,
  index,
  foreignKey,
  sql,
  eq,
  and,
  or,
  asc,
  desc,
} from '../tgcloudSqliteRuntime.js';
