/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.8.5.1.23.2
 * Local Synthetic SQLite Verification Runtime for `staging-probes/phase-1-8-5-1-23/`
 *
 * LOCAL TEST EVIDENCE ONLY — NOT LIVE TELEGRAM SERVERLESS PLATFORM EVIDENCE.
 * Backed by `better-sqlite3` with WAL mode so local tests can verify:
 * - Real SQLite DDL including partial unique indexes (`CREATE UNIQUE INDEX ... WHERE ...`).
 * - Real SQLite transactions, rollback, mid-tx constraint rollback, and cross-connection persistence.
 * - Real `ON CONFLICT DO NOTHING / DO UPDATE ... WHERE ... RETURNING *`.
 * - Controlled zero-network `sdk/fetch` handler, in-memory `kv`, and `tasks.enqueue` recorder.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

interface ColumnDef {
  kind: 'column';
  tableName?: string;
  propName?: string;
  sqlName: string;
  sqlType: 'INTEGER' | 'TEXT';
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isNotNull: boolean;
  isUnique: boolean;
  defaultValue?: string | number;
}

class ColumnBuilder implements ColumnDef {
  public readonly kind = 'column' as const;
  public tableName?: string;
  public propName?: string;
  public isPrimaryKey = false;
  public isAutoIncrement = false;
  public isNotNull = false;
  public isUnique = false;
  public defaultValue?: string | number;

  constructor(
    public readonly sqlName: string,
    public readonly sqlType: 'INTEGER' | 'TEXT'
  ) {}

  primaryKey(opts?: { autoIncrement?: boolean }): this {
    this.isPrimaryKey = true;
    this.isAutoIncrement = Boolean(opts?.autoIncrement);
    return this;
  }

  notNull(): this {
    this.isNotNull = true;
    return this;
  }

  unique(): this {
    this.isUnique = true;
    return this;
  }

  default(val: string | number): this {
    this.defaultValue = val;
    return this;
  }

  references(): never {
    throw new Error('TGCLOUD_SDK_ERROR: .references() is not supported in tgcloud schema.js');
  }
}

export interface SqlFragment {
  kind: 'sql';
  text: string;
  params: unknown[];
}

export function sql(strings: TemplateStringsArray, ...values: unknown[]): SqlFragment {
  let text = '';
  const params: unknown[] = [];
  for (let i = 0; i < strings.length; i += 1) {
    text += strings[i];
    if (i < values.length) {
      const val = values[i];
      if (val && typeof val === 'object' && 'kind' in val && (val as ColumnDef).kind === 'column') {
        text += (val as ColumnDef).sqlName;
      } else if (val && typeof val === 'object' && 'kind' in val && (val as SqlFragment).kind === 'sql') {
        const frag = val as SqlFragment;
        text += frag.text;
        params.push(...frag.params);
      } else {
        text += '?';
        params.push(val);
      }
    }
  }
  return { kind: 'sql', text, params };
}

export function integer(name: string): ColumnBuilder {
  return new ColumnBuilder(name, 'INTEGER');
}

export function text(name: string): ColumnBuilder {
  return new ColumnBuilder(name, 'TEXT');
}

interface ConstraintDef {
  kind: 'unique_constraint' | 'index_constraint' | 'unique_index_constraint';
  name: string;
  columns: string[];
  whereClause?: string;
}

export function unique(name: string) {
  return {
    on: (...cols: ColumnDef[]): ConstraintDef => ({
      kind: 'unique_constraint',
      name,
      columns: cols.map((c) => c.sqlName),
    }),
  };
}

export function index(name: string) {
  return {
    on: (...cols: ColumnDef[]): ConstraintDef => ({
      kind: 'index_constraint',
      name,
      columns: cols.map((c) => c.sqlName),
    }),
  };
}

export function uniqueIndex(name: string) {
  return {
    on: (...cols: ColumnDef[]) => {
      const def: ConstraintDef & { where: (frag: SqlFragment) => ConstraintDef } = {
        kind: 'unique_index_constraint',
        name,
        columns: cols.map((c) => c.sqlName),
        where: (frag: SqlFragment) => ({
          kind: 'unique_index_constraint',
          name,
          columns: cols.map((c) => c.sqlName),
          whereClause: frag.text,
        }),
      };
      return def;
    },
  };
}

export function foreignKey(): never {
  throw new Error('TGCLOUD_SDK_ERROR: foreignKey() is not supported in tgcloud schema.js');
}

export interface TableSchema {
  __tableName: string;
  __columns: Record<string, ColumnBuilder>;
  __constraints: ConstraintDef[];
  [prop: string]: unknown;
}

export function table<T extends Record<string, ColumnBuilder>>(
  name: string,
  columns: T,
  extraConfig?: (cols: T) => Record<string, ConstraintDef>
): TableSchema & T {
  for (const [propName, col] of Object.entries(columns)) {
    col.tableName = name;
    col.propName = propName;
  }
  const constraints = extraConfig ? Object.values(extraConfig(columns)) : [];
  const schemaObj = {
    __tableName: name,
    __columns: columns,
    __constraints: constraints,
    ...columns,
  };
  return schemaObj as TableSchema & T;
}

interface Expr {
  sqlText: string;
  params: unknown[];
}

export function eq(col: ColumnDef, value: unknown): Expr {
  return { sqlText: `${col.sqlName} = ?`, params: [value] };
}

export function and(...exprs: Expr[]): Expr {
  return {
    sqlText: `(${exprs.map((e) => e.sqlText).join(' AND ')})`,
    params: exprs.flatMap((e) => e.params),
  };
}

export function or(...exprs: Expr[]): Expr {
  return {
    sqlText: `(${exprs.map((e) => e.sqlText).join(' OR ')})`,
    params: exprs.flatMap((e) => e.params),
  };
}

export function asc(col: ColumnDef): { col: ColumnDef; dir: 'ASC' } {
  return { col, dir: 'ASC' };
}

function mapRowToCamel(tbl: TableSchema, raw: Record<string, unknown> | undefined) {
  if (!raw) return undefined;
  const out: Record<string, unknown> = {};
  for (const [prop, col] of Object.entries(tbl.__columns)) {
    if (col.sqlName in raw) {
      out[prop] = raw[col.sqlName];
    }
  }
  return out;
}

function createDbAdapter(getSqlite: () => Database.Database) {
  const core = {
    select() {
      let targetTable: TableSchema | null = null;
      let whereExpr: Expr | null = null;
      let orderClause: { col: ColumnDef; dir: 'ASC' | 'DESC' } | null = null;

      const builder = {
        from(tbl: TableSchema) {
          targetTable = tbl;
          return builder;
        },
        where(expr: Expr) {
          whereExpr = expr;
          return builder;
        },
        orderBy(ord: { col: ColumnDef; dir: 'ASC' | 'DESC' }) {
          orderClause = ord;
          return builder;
        },
        async all() {
          if (!targetTable) throw new Error('Missing table');
          let q = `SELECT * FROM ${targetTable.__tableName}`;
          const params: unknown[] = [];
          if (whereExpr) {
            q += ` WHERE ${whereExpr.sqlText}`;
            params.push(...whereExpr.params);
          }
          if (orderClause) {
            q += ` ORDER BY ${orderClause.col.sqlName} ${orderClause.dir}`;
          }
          const rows = getSqlite().prepare(q).all(...params) as Record<string, unknown>[];
          return rows.map((r) => mapRowToCamel(targetTable!, r));
        },
        async get() {
          const rows = await builder.all();
          return rows[0];
        },
      };
      return builder;
    },

    insert(tbl: TableSchema) {
      let rowsToInsert: Record<string, unknown>[] = [];
      let ignoreConflict = false;

      const execInsert = (withReturning: boolean) => {
        const sqlite = getSqlite();
        const returned: Record<string, unknown>[] = [];
        const verb = ignoreConflict ? 'INSERT OR IGNORE INTO' : 'INSERT INTO';

        for (const item of rowsToInsert) {
          const cols: string[] = [];
          const vals: unknown[] = [];
          for (const [prop, col] of Object.entries(tbl.__columns)) {
            if (item[prop] !== undefined) {
              cols.push(col.sqlName);
              vals.push(item[prop]);
            }
          }
          const placeholders = cols.map(() => '?').join(', ');
          const q = `${verb} ${tbl.__tableName} (${cols.join(', ')}) VALUES (${placeholders})${withReturning ? ' RETURNING *' : ''}`;
          const stmt = sqlite.prepare(q);
          if (withReturning) {
            const res = stmt.all(...vals) as Record<string, unknown>[];
            for (const r of res) {
              const mapped = mapRowToCamel(tbl, r);
              if (mapped) returned.push(mapped);
            }
          } else {
            stmt.run(...vals);
          }
        }
        return returned;
      };

      const builder = {
        values(v: Record<string, unknown> | Record<string, unknown>[]) {
          rowsToInsert = Array.isArray(v) ? v : [v];
          return builder;
        },
        onConflictDoNothing() {
          ignoreConflict = true;
          return builder;
        },
        async run() {
          execInsert(false);
          return { ok: true };
        },
        async returning() {
          return execInsert(true);
        },
      };
      return builder;
    },

    update(tbl: TableSchema) {
      let setObj: Record<string, unknown> = {};
      let whereExpr: Expr | null = null;

      const execUpdate = (withReturning: boolean) => {
        const setParts: string[] = [];
        const params: unknown[] = [];
        for (const [prop, val] of Object.entries(setObj)) {
          const col = tbl.__columns[prop];
          if (!col) continue;
          if (val && typeof val === 'object' && 'kind' in val && (val as SqlFragment).kind === 'sql') {
            const frag = val as SqlFragment;
            setParts.push(`${col.sqlName} = ${frag.text}`);
            params.push(...frag.params);
          } else {
            setParts.push(`${col.sqlName} = ?`);
            params.push(val);
          }
        }
        let q = `UPDATE ${tbl.__tableName} SET ${setParts.join(', ')}`;
        if (whereExpr) {
          q += ` WHERE ${whereExpr.sqlText}`;
          params.push(...whereExpr.params);
        }
        if (withReturning) {
          q += ' RETURNING *';
        }
        const stmt = getSqlite().prepare(q);
        if (withReturning) {
          const rows = stmt.all(...params) as Record<string, unknown>[];
          return rows.map((r) => mapRowToCamel(tbl, r));
        }
        stmt.run(...params);
        return [];
      };

      const builder = {
        set(obj: Record<string, unknown>) {
          setObj = obj;
          return builder;
        },
        where(expr: Expr) {
          whereExpr = expr;
          return builder;
        },
        async run() {
          execUpdate(false);
          return { ok: true };
        },
        async returning() {
          return execUpdate(true);
        },
      };
      return builder;
    },

    delete(tbl: TableSchema) {
      let whereExpr: Expr | null = null;
      const execDelete = (withReturning: boolean) => {
        let q = `DELETE FROM ${tbl.__tableName}`;
        const params: unknown[] = [];
        if (whereExpr) {
          q += ` WHERE ${whereExpr.sqlText}`;
          params.push(...whereExpr.params);
        }
        if (withReturning) {
          q += ' RETURNING *';
        }
        const stmt = getSqlite().prepare(q);
        if (withReturning) {
          const rows = stmt.all(...params) as Record<string, unknown>[];
          return rows.map((r) => mapRowToCamel(tbl, r));
        }
        stmt.run(...params);
        return [];
      };

      const builder = {
        where(expr: Expr) {
          whereExpr = expr;
          return builder;
        },
        async run() {
          execDelete(false);
          return { ok: true };
        },
        async returning() {
          return execDelete(true);
        },
      };
      return builder;
    },

    async run(frag: SqlFragment) {
      const stmt = getSqlite().prepare(frag.text);
      return stmt.run(...frag.params);
    },

    async all(frag: SqlFragment) {
      const stmt = getSqlite().prepare(frag.text);
      if (stmt.reader) {
        return stmt.all(...frag.params);
      }
      stmt.run(...frag.params);
      return [];
    },
  };

  return {
    ...core,
    async transaction<T>(fn: (tx: typeof core) => Promise<T>): Promise<T> {
      const sqlite = getSqlite();
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(core);
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // Ignore if already rolled back
        }
        throw err;
      }
    },
  };
}

// Active local SQLite connection & temp file lifecycle
let activeDbPath: string | null = null;
let activeSqlite: Database.Database | null = null;
let lastSchemaTables: TableSchema[] = [];

function getActiveSqlite(): Database.Database {
  if (!activeSqlite) {
    throw new Error('Local synthetic SQLite database not initialized; call initLocalSyntheticDb(tables).');
  }
  return activeSqlite;
}

export function applySchemaToSqlite(sqlite: Database.Database, tables: TableSchema[]) {
  for (const tbl of tables) {
    const colDefs: string[] = [];
    for (const col of Object.values(tbl.__columns)) {
      let line = `${col.sqlName} ${col.sqlType}`;
      if (col.isPrimaryKey) {
        line += col.isAutoIncrement ? ' PRIMARY KEY AUTOINCREMENT' : ' PRIMARY KEY';
      }
      if (col.isNotNull) line += ' NOT NULL';
      if (col.isUnique && !col.isPrimaryKey) line += ' UNIQUE';
      if (col.defaultValue !== undefined) {
        line +=
          typeof col.defaultValue === 'string'
            ? ` DEFAULT '${col.defaultValue.replace(/'/g, "''")}'`
            : ` DEFAULT ${col.defaultValue}`;
      }
      colDefs.push(line);
    }

    for (const c of tbl.__constraints) {
      if (c.kind === 'unique_constraint') {
        colDefs.push(`CONSTRAINT ${c.name} UNIQUE (${c.columns.join(', ')})`);
      }
    }

    sqlite.exec(`CREATE TABLE IF NOT EXISTS ${tbl.__tableName} (${colDefs.join(', ')})`);

    for (const c of tbl.__constraints) {
      if (c.kind === 'index_constraint') {
        sqlite.exec(
          `CREATE INDEX IF NOT EXISTS ${c.name} ON ${tbl.__tableName} (${c.columns.join(', ')})`
        );
      } else if (c.kind === 'unique_index_constraint') {
        const whereSql = c.whereClause ? ` WHERE ${c.whereClause}` : '';
        sqlite.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${c.name} ON ${tbl.__tableName} (${c.columns.join(', ')})${whereSql}`
        );
      }
    }
  }
}

export function initLocalSyntheticDb(tables: TableSchema[]): { dbPath: string } {
  closeLocalSyntheticDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-probes-23-2-'));
  activeDbPath = path.join(dir, 'synthetic.sqlite');
  activeSqlite = new Database(activeDbPath);
  activeSqlite.pragma('journal_mode = WAL');
  activeSqlite.pragma('busy_timeout = 5000');
  activeSqlite.pragma('foreign_keys = OFF'); // Mirrors official tgcloud runtime
  lastSchemaTables = tables;
  applySchemaToSqlite(activeSqlite, tables);
  kvStore.clear();
  enqueuedTasks.length = 0;
  return { dbPath: activeDbPath };
}

/**
 * Simulates a completely separate invocation / fresh isolate connection against the SAME
 * persistent SQLite database file (for P1 cross-invocation persistence & P3 migration persistence).
 */
export function reopenLocalSyntheticDb(reapplySchema = false) {
  if (!activeDbPath) {
    throw new Error('Cannot reopen uninitialized local synthetic DB.');
  }
  if (activeSqlite) {
    activeSqlite.close();
  }
  activeSqlite = new Database(activeDbPath);
  activeSqlite.pragma('journal_mode = WAL');
  activeSqlite.pragma('busy_timeout = 5000');
  activeSqlite.pragma('foreign_keys = OFF');
  if (reapplySchema && lastSchemaTables.length > 0) {
    applySchemaToSqlite(activeSqlite, lastSchemaTables);
  }
}

export function getActiveSyntheticDbPath(): string {
  if (!activeDbPath) throw new Error('No active synthetic DB path.');
  return activeDbPath;
}

export function closeLocalSyntheticDb() {
  if (activeSqlite) {
    try {
      activeSqlite.close();
    } catch {
      // Ignore close error
    }
    activeSqlite = null;
  }
  if (activeDbPath) {
    const dir = path.dirname(activeDbPath);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
    activeDbPath = null;
  }
}

export const db = createDbAdapter(getActiveSqlite);

// Local KV mock (zero network)
const kvStore = new Map<string, unknown>();

export const kv = {
  async get(key: string) {
    return kvStore.has(key) ? structuredClone(kvStore.get(key)) : null;
  },
  async set(key: string, value: unknown) {
    kvStore.set(key, structuredClone(value));
  },
  async delete(key: string) {
    kvStore.delete(key);
  },
};

// Local tasks.enqueue recorder (documented SDK surface)
export const enqueuedTasks: Array<{ taskName: string; payload: unknown; options?: unknown }> = [];

export const tasks = {
  async enqueue(taskName: string, payload: unknown, options?: unknown) {
    enqueuedTasks.push({ taskName, payload, options });
  },
};

// Local zero-network `sdk/fetch` interceptor
type FetchHandler = (
  url: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string }
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

let customFetchHandler: FetchHandler | null = null;

export function setLocalSdkFetchHandler(handler: FetchHandler | null) {
  customFetchHandler = handler;
}

export async function fetch(
  url: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string }
) {
  if (!customFetchHandler) {
    throw new Error('LOCAL_SDK_FETCH_BLOCKED: Live network calls are forbidden in local Phase 1.8.5.1.23.2 tests.');
  }
  return customFetchHandler(url, options);
}
