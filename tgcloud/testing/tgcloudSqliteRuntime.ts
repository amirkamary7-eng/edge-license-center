/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 1.7.1 Step 1.1
 * Local SQLite Verification Runtime for Telegram Serverless (`sdk` and `sdk/db`)
 *
 * Step 1.1 Hardening:
 * - Enforces `PRAGMA foreign_keys = ON` on every SQLite connection.
 * - Compiles `SCHEMA_FOREIGN_KEYS` into real SQLite `FOREIGN KEY (...) REFERENCES ...`
 *   table constraints so relational integrity is strictly enforced at the engine level.
 * - Replicates official `@tgcloud/cli@0.3.0` (`docs/tgcloud-sdk.md`) behavior:
 *   1. `.references()` and `foreignKey()` throw at declaration time.
 *   2. Query builders (`select`, `insert`, `update`, `delete`, `returning`) are both
 *      directly awaitable (`then`able) and expose terminal `.run()`, `.all()`, `.get()`, `.values()`.
 *   3. Exports `kv` and `EndpointError` from `'sdk'`.
 */

import Database from 'better-sqlite3';

export interface ForeignKeyDeclaration {
  childTable: string;
  childColumn: string;
  parentTable: string;
  parentColumn: string;
  onDelete?: 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'NO ACTION' | string;
  onUpdate?: 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'NO ACTION' | string;
}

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

  /**
   * Matches official `tgcloud` SDK: `.references()` throws at declaration time.
   */
  references(): never {
    throw new Error('TGCLOUD_SDK_ERROR: .references() is not supported in tgcloud schema.js');
  }
}

export function integer(name: string): ColumnBuilder {
  return new ColumnBuilder(name, 'INTEGER');
}

export function text(name: string): ColumnBuilder {
  return new ColumnBuilder(name, 'TEXT');
}

export interface SqlFragment {
  kind: 'sql';
  text: string;
  sql: string;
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
        text += `"${(val as ColumnDef).sqlName}"`;
      } else if (
        val &&
        typeof val === 'object' &&
        'kind' in val &&
        (val as SqlFragment).kind === 'sql'
      ) {
        const frag = val as SqlFragment;
        text += frag.text;
        params.push(...frag.params);
      } else {
        text += '?';
        params.push(val);
      }
    }
  }
  return { kind: 'sql', text, sql: text, params };
}

sql.raw = function rawSql(raw: string): SqlFragment {
  return { kind: 'sql', text: raw, sql: raw, params: [] };
};

export interface TableConstraintDef {
  kind: 'unique_constraint' | 'index_constraint' | 'unique_index_constraint';
  name: string;
  columns: string[];
  whereClause?: string;
}

export function unique(name: string) {
  return {
    on: (...cols: ColumnDef[]): TableConstraintDef => ({
      kind: 'unique_constraint' as const,
      name,
      columns: cols.map((c) => c.sqlName),
    }),
  };
}

export function index(name: string) {
  return {
    on: (...cols: ColumnDef[]): TableConstraintDef => ({
      kind: 'index_constraint' as const,
      name,
      columns: cols.map((c) => c.sqlName),
    }),
  };
}

export function uniqueIndex(name: string) {
  return {
    on: (...cols: ColumnDef[]) => {
      const baseDef: TableConstraintDef & { where: (frag: SqlFragment) => TableConstraintDef } = {
        kind: 'unique_index_constraint',
        name,
        columns: cols.map((c) => c.sqlName),
        where: (frag: SqlFragment): TableConstraintDef => ({
          kind: 'unique_index_constraint',
          name,
          columns: cols.map((c) => c.sqlName),
          whereClause: frag.text,
        }),
      };
      return baseDef;
    },
  };
}

export function foreignKey(): never {
  throw new Error('TGCLOUD_SDK_ERROR: foreignKey() is not supported in tgcloud schema.js');
}

export interface TableSchema {
  __tableName: string;
  __columns: Record<string, ColumnBuilder>;
  __constraints: TableConstraintDef[];
  [prop: string]: unknown;
}

export function table(
  tableName: string,
  columns: Record<string, ColumnBuilder>,
  extraBuilder?: (t: Record<string, ColumnBuilder>) => Record<string, TableConstraintDef>
): TableSchema {
  for (const [prop, col] of Object.entries(columns)) {
    col.tableName = tableName;
    col.propName = prop;
  }
  const extraObj = extraBuilder ? extraBuilder(columns) : {};
  const constraints = Object.values(extraObj);

  const schemaObj: TableSchema = {
    __tableName: tableName,
    __columns: columns,
    __constraints: constraints,
  };
  for (const [prop, col] of Object.entries(columns)) {
    schemaObj[prop] = col;
  }
  return schemaObj;
}

export interface WhereCondition {
  sql: string;
  params: unknown[];
}

export function eq(col: ColumnDef, value: unknown): WhereCondition {
  return {
    sql: `"${col.sqlName}" = ?`,
    params: [value],
  };
}

function assertWhereCondition(cond: unknown): WhereCondition {
  if (
    !cond ||
    typeof cond !== 'object' ||
    ('kind' in cond && (cond as { kind?: unknown }).kind === 'sql') ||
    typeof (cond as WhereCondition).sql !== 'string' ||
    !Array.isArray((cond as WhereCondition).params)
  ) {
    throw new Error(
      'TGCLOUD_SDK_ERROR: raw sql fragments inside and()/or()/where() are unverified in tgcloud query builders; use db.all(sql`...`) or db.run(sql`...`) instead.'
    );
  }
  return cond as WhereCondition;
}

export function and(...conditions: WhereCondition[]): WhereCondition {
  const validated = conditions.map(assertWhereCondition);
  return {
    sql: `(${validated.map((c) => c.sql).join(' AND ')})`,
    params: validated.flatMap((c) => c.params),
  };
}

export function or(...conditions: WhereCondition[]): WhereCondition {
  const validated = conditions.map(assertWhereCondition);
  return {
    sql: `(${validated.map((c) => c.sql).join(' OR ')})`,
    params: validated.flatMap((c) => c.params),
  };
}

export function asc(col: ColumnDef): { col: ColumnDef; dir: 'ASC' } {
  return { col, dir: 'ASC' };
}

export function desc(col: ColumnDef): { col: ColumnDef; dir: 'DESC' } {
  return { col, dir: 'DESC' };
}

export class EndpointError extends Error {
  public readonly type = 'ENDPOINT_ERROR';
  public readonly description: string;
  public readonly parameters: Record<string, unknown>;

  constructor(description: string, parameters: Record<string, unknown> = {}) {
    if (typeof description !== 'string') {
      throw new TypeError('EndpointError description must be a string');
    }
    if (
      parameters === null ||
      typeof parameters !== 'object' ||
      Array.isArray(parameters)
    ) {
      throw new TypeError('EndpointError parameters must be a plain object');
    }
    super(description);
    this.name = 'EndpointError';
    this.description = description;
    this.parameters = parameters;
  }
}

function mapSqlRowToProps(
  tableSchema: TableSchema,
  sqlRow: Record<string, unknown>
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [prop, col] of Object.entries(tableSchema.__columns)) {
    mapped[prop] = sqlRow[col.sqlName];
  }
  return mapped;
}

export { table as sqliteTable };

export type BaseTgcloudKvMock = {
  __rawStore: Map<string, unknown>;
  __deleteMethod: 'del' | 'delete';
  get(key: string, _options?: { consistent?: boolean }): Promise<unknown>;
  set(key: string, value: unknown): Promise<boolean>;
  compareAndSwap(
    key: string,
    expected: unknown,
    value: unknown
  ): Promise<{ ok: boolean; value: unknown }>;
};

export type DelOnlyTgcloudKvMock = BaseTgcloudKvMock & {
  __deleteMethod: 'del';
  del(key: string): Promise<boolean>;
};

export type DeleteOnlyTgcloudKvMock = BaseTgcloudKvMock & {
  __deleteMethod: 'delete';
  delete(key: string): Promise<boolean>;
};

export function createTgcloudKvMock(options: { deleteMethod: 'delete' }): DeleteOnlyTgcloudKvMock;
export function createTgcloudKvMock(options?: { deleteMethod?: 'del' }): DelOnlyTgcloudKvMock;
export function createTgcloudKvMock(
  options?: { deleteMethod?: 'del' | 'delete' }
): DelOnlyTgcloudKvMock | DeleteOnlyTgcloudKvMock {
  const deleteMethod = options?.deleteMethod ?? 'del';
  const store = new Map<string, unknown>();
  const base = {
    __rawStore: store,
    __deleteMethod: deleteMethod,
    async get(key: string, _options?: { consistent?: boolean }): Promise<unknown> {
      if (typeof key !== 'string' || !key) {
        throw new TypeError('KV key must be a non-empty string');
      }
      const val = store.get(key);
      return val === undefined ? null : structuredClone(val);
    },
    async set(key: string, value: unknown): Promise<boolean> {
      if (typeof key !== 'string' || !key) {
        throw new TypeError('KV key must be a non-empty string');
      }
      store.set(key, JSON.parse(JSON.stringify(value)));
      return true;
    },
    async compareAndSwap(
      key: string,
      expected: unknown,
      value: unknown
    ): Promise<{ ok: boolean; value: unknown }> {
      if (typeof key !== 'string' || !key) {
        throw new TypeError('KV key must be a non-empty string');
      }
      const currentRaw = store.get(key);
      const currentVal = currentRaw === undefined ? null : structuredClone(currentRaw);
      const expectedNormalized =
        expected === null || expected === undefined
          ? null
          : JSON.parse(JSON.stringify(expected));
      const matches =
        currentVal === null && expectedNormalized === null
          ? true
          : currentVal !== null &&
            expectedNormalized !== null &&
            JSON.stringify(currentVal) === JSON.stringify(expectedNormalized);

      if (!matches) {
        return { ok: false, value: currentVal };
      }
      const stored = JSON.parse(JSON.stringify(value));
      store.set(key, stored);
      return { ok: true, value: structuredClone(stored) };
    },
  };

  // Strictly expose ONLY ONE delete method so tests never conceal kv.del vs kv.delete mismatches.
  if (deleteMethod === 'delete') {
    return {
      ...base,
      __deleteMethod: 'delete',
      async delete(key: string): Promise<boolean> {
        return store.delete(key);
      },
    };
  }
  return {
    ...base,
    __deleteMethod: 'del',
    async del(key: string): Promise<boolean> {
      return store.delete(key);
    },
  };
}

/**
 * Legacy Trial test KV helper (strictly `kv.del` only, zero `kv.delete` alias) — preserves untouched `trial.test.ts`.
 */
export function createTgcloudKvStore(): DelOnlyTgcloudKvMock {
  return createTgcloudKvMock({ deleteMethod: 'del' });
}

/**
 * Strict KV store for synthetic probe tests matching documented `kv.delete(key)` only
 * (does NOT expose `kv.del` alias).
 */
export function createStrictDocumentedKvStore(): DeleteOnlyTgcloudKvMock {
  return createTgcloudKvMock({ deleteMethod: 'delete' });
}

export function createTgcloudSqliteClient(sqlite: Database.Database) {
  // Step 1.1 Requirement: strictly enable PRAGMA foreign_keys = ON
  sqlite.pragma('foreign_keys = ON');

  return {
    __rawSqlite: sqlite,

    getForeignKeyPragma(): number {
      return Number(sqlite.pragma('foreign_keys', { simple: true }));
    },

    checkForeignKeys(): unknown[] {
      return sqlite.pragma('foreign_key_check') as unknown[];
    },

    applySchema(
      tables: TableSchema[],
      foreignKeys: readonly ForeignKeyDeclaration[] = []
    ): void {
      sqlite.pragma('foreign_keys = ON');

      for (const tbl of tables) {
        const colDefs: string[] = [];
        for (const col of Object.values(tbl.__columns)) {
          let def = `"${col.sqlName}" ${col.sqlType}`;
          if (col.isPrimaryKey) {
            def += ' PRIMARY KEY';
            if (col.isAutoIncrement) {
              def += ' AUTOINCREMENT';
            }
          }
          if (col.isNotNull) {
            def += ' NOT NULL';
          }
          if (col.isUnique && !col.isPrimaryKey) {
            def += ' UNIQUE';
          }
          if (col.defaultValue !== undefined) {
            const formatted =
              typeof col.defaultValue === 'string'
                ? `'${col.defaultValue.replace(/'/g, "''")}'`
                : String(col.defaultValue);
            def += ` DEFAULT ${formatted}`;
          }
          colDefs.push(def);
        }

        const tableFks = foreignKeys.filter((fk) => fk.childTable === tbl.__tableName);
        for (const fk of tableFks) {
          const onDelete = fk.onDelete ?? 'RESTRICT';
          const onUpdate = fk.onUpdate ?? 'RESTRICT';
          colDefs.push(
            `FOREIGN KEY ("${fk.childColumn}") REFERENCES "${fk.parentTable}"("${fk.parentColumn}") ON DELETE ${onDelete} ON UPDATE ${onUpdate}`
          );
        }

        sqlite.exec(`CREATE TABLE IF NOT EXISTS "${tbl.__tableName}" (${colDefs.join(', ')});`);

        for (const constraint of tbl.__constraints) {
          const colsSql = constraint.columns.map((c) => `"${c}"`).join(', ');
          if (constraint.kind === 'unique_constraint') {
            sqlite.exec(
              `CREATE UNIQUE INDEX IF NOT EXISTS "${constraint.name}" ON "${tbl.__tableName}" (${colsSql});`
            );
          } else if (constraint.kind === 'unique_index_constraint') {
            const whereSql = constraint.whereClause ? ` WHERE ${constraint.whereClause}` : '';
            sqlite.exec(
              `CREATE UNIQUE INDEX IF NOT EXISTS "${constraint.name}" ON "${tbl.__tableName}" (${colsSql})${whereSql};`
            );
          } else {
            sqlite.exec(
              `CREATE INDEX IF NOT EXISTS "${constraint.name}" ON "${tbl.__tableName}" (${colsSql});`
            );
          }
        }
      }
    },

    insert(tbl: TableSchema) {
      let rowsToInsert: Record<string, unknown>[] = [];
      let ignoreConflict = false;
      let conflictTargetCol: ColumnDef | null = null;
      let withReturning = false;

      const executeInsert = () => {
        const returnedRows: Array<Record<string, unknown>> = [];
        let totalChanges = 0;
        let lastRowid = 0;

        for (const rowValues of rowsToInsert) {
          const sqlColNames: string[] = [];
          const placeholders: string[] = [];
          const bindValues: unknown[] = [];

          for (const [prop, col] of Object.entries(tbl.__columns)) {
            if (rowValues[prop] !== undefined) {
              sqlColNames.push(`"${col.sqlName}"`);
              placeholders.push('?');
              bindValues.push(rowValues[prop]);
            }
          }

          const conflictClause = ignoreConflict
            ? conflictTargetCol
              ? ` ON CONFLICT ("${conflictTargetCol.sqlName}") DO NOTHING`
              : ' ON CONFLICT DO NOTHING'
            : '';
          const returningClause = withReturning ? ' RETURNING *' : '';
          const q = `INSERT INTO "${tbl.__tableName}" (${sqlColNames.join(', ')}) VALUES (${placeholders.join(', ')})${conflictClause}${returningClause}`;

          const stmt = sqlite.prepare(q);
          if (withReturning) {
            const rows = stmt.all(...bindValues) as Array<Record<string, unknown>>;
            for (const r of rows) {
              returnedRows.push(mapSqlRowToProps(tbl, r));
            }
          } else {
            const info = stmt.run(...bindValues);
            totalChanges += info.changes;
            lastRowid = Number(info.lastInsertRowid);
          }
        }

        if (withReturning) {
          return returnedRows;
        }
        return {
          rowsAffected: totalChanges,
          lastInsertRowid: lastRowid,
          rows: [],
        };
      };

      const builder = {
        values(vals: Record<string, unknown> | Record<string, unknown>[]) {
          rowsToInsert = Array.isArray(vals) ? vals : [vals];
          return builder;
        },
        onConflictDoNothing(opts?: { target?: ColumnDef }) {
          ignoreConflict = true;
          if (opts && opts.target !== undefined) {
            const target = opts.target;
            if (!target || target.kind !== 'column' || !target.sqlName) {
              throw new Error(
                'TGCLOUD_SDK_ERROR: onConflictDoNothing({ target }) requires a valid column reference.'
              );
            }
            if (target.tableName && target.tableName !== tbl.__tableName) {
              throw new Error(
                `TGCLOUD_SDK_ERROR: onConflictDoNothing({ target }) column "${target.sqlName}" belongs to "${target.tableName}", not "${tbl.__tableName}".`
              );
            }
            conflictTargetCol = target;
          } else {
            conflictTargetCol = null;
          }
          return builder;
        },
        returning() {
          withReturning = true;
          return builder;
        },
        async run() {
          return executeInsert();
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
          return Promise.resolve()
            .then(() => executeInsert())
            .then(onfulfilled, onrejected);
        },
      };

      return builder;
    },

    select() {
      let targetTable: TableSchema | null = null;
      let whereCond: WhereCondition | null = null;
      let orderClause: { col: ColumnDef; dir: 'ASC' | 'DESC' } | null = null;

      const runAll = () => {
        if (!targetTable) {
          throw new Error('SELECT_MISSING_TABLE');
        }
        const whereClause = whereCond ? ` WHERE ${whereCond.sql}` : '';
        const orderSql = orderClause
          ? ` ORDER BY "${orderClause.col.sqlName}" ${orderClause.dir}`
          : '';
        const q = `SELECT * FROM "${targetTable.__tableName}"${whereClause}${orderSql}`;
        const rows = sqlite
          .prepare(q)
          .all(...(whereCond ? whereCond.params : [])) as Array<Record<string, unknown>>;
        return rows.map((r) => mapSqlRowToProps(targetTable!, r));
      };

      const builder = {
        from(tbl: TableSchema) {
          targetTable = tbl;
          return builder;
        },
        where(cond: WhereCondition) {
          whereCond = cond;
          return builder;
        },
        orderBy(ord: { col: ColumnDef; dir: 'ASC' | 'DESC' }) {
          orderClause = ord;
          return builder;
        },
        async all() {
          return runAll();
        },
        async get() {
          const rows = runAll();
          return rows[0] ?? null;
        },
        async values() {
          const rows = runAll();
          return rows.map((r) => Object.values(r));
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
          return Promise.resolve()
            .then(() => runAll())
            .then(onfulfilled, onrejected);
        },
      };

      return builder;
    },

    delete(tbl: TableSchema) {
      let whereCond: WhereCondition | null = null;
      let withReturning = false;

      const executeDelete = () => {
        const whereClause = whereCond ? ` WHERE ${whereCond.sql}` : '';
        const returningClause = withReturning ? ' RETURNING *' : '';
        const sql = `DELETE FROM "${tbl.__tableName}"${whereClause}${returningClause}`;
        const stmt = sqlite.prepare(sql);
        if (withReturning) {
          const rows = stmt.all(...(whereCond ? whereCond.params : [])) as Array<
            Record<string, unknown>
          >;
          return rows.map((r) => mapSqlRowToProps(tbl, r));
        }
        const info = stmt.run(...(whereCond ? whereCond.params : []));
        return {
          rowsAffected: info.changes,
          lastInsertRowid: 0,
          rows: [],
        };
      };

      const builder = {
        where(cond: WhereCondition) {
          whereCond = cond;
          return builder;
        },
        returning() {
          withReturning = true;
          return builder;
        },
        async run() {
          return executeDelete();
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
          return Promise.resolve()
            .then(() => executeDelete())
            .then(onfulfilled, onrejected);
        },
      };

      return builder;
    },

    update(tbl: TableSchema) {
      let updateValues: Record<string, unknown> = {};
      let whereCond: WhereCondition | null = null;
      let withReturning = false;

      const executeUpdate = () => {
        const setParts: string[] = [];
        const bindValues: unknown[] = [];
        for (const [prop, col] of Object.entries(tbl.__columns)) {
          if (updateValues[prop] !== undefined) {
            const val = updateValues[prop];
            if (
              val &&
              typeof val === 'object' &&
              'kind' in val &&
              (val as SqlFragment).kind === 'sql'
            ) {
              throw new Error(
                'TGCLOUD_SDK_ERROR: raw sql fragments inside update().set() are unverified in tgcloud; use db.all(sql`UPDATE ... RETURNING *`) instead.'
              );
            }
            setParts.push(`"${col.sqlName}" = ?`);
            bindValues.push(val);
          }
        }
        const whereClause = whereCond ? ` WHERE ${whereCond.sql}` : '';
        const returningClause = withReturning ? ' RETURNING *' : '';
        const q = `UPDATE "${tbl.__tableName}" SET ${setParts.join(', ')}${whereClause}${returningClause}`;
        const stmt = sqlite.prepare(q);
        if (withReturning) {
          const rows = stmt.all(
            ...bindValues,
            ...(whereCond ? whereCond.params : [])
          ) as Array<Record<string, unknown>>;
          return rows.map((r) => mapSqlRowToProps(tbl, r));
        }
        const info = stmt.run(...bindValues, ...(whereCond ? whereCond.params : []));
        return {
          rowsAffected: info.changes,
          lastInsertRowid: 0,
          rows: [],
        };
      };

      const builder = {
        set(vals: Record<string, unknown>) {
          updateValues = vals;
          return builder;
        },
        where(cond: WhereCondition) {
          whereCond = cond;
          return builder;
        },
        returning() {
          withReturning = true;
          return builder;
        },
        async run() {
          return executeUpdate();
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
          return Promise.resolve()
            .then(() => executeUpdate())
            .then(onfulfilled, onrejected);
        },
      };

      return builder;
    },

    async run(frag: SqlFragment) {
      const stmt = sqlite.prepare(frag.text);
      return stmt.run(...frag.params);
    },

    async all(frag: SqlFragment) {
      const stmt = sqlite.prepare(frag.text);
      if (stmt.reader) {
        return stmt.all(...frag.params);
      }
      stmt.run(...frag.params);
      return [];
    },

    async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this);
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

const defaultMemoryDb = new Database(':memory:');
let activeSdkDb: object = createTgcloudSqliteClient(defaultMemoryDb);
let activeSdkKv: object = createTgcloudKvMock();

export const enqueuedTestTasks: Array<{ taskName: string; payload: unknown; options?: unknown }> = [];

export function clearEnqueuedTestTasks(): void {
  enqueuedTestTasks.length = 0;
}

export const tasks = {
  async enqueue(taskName: string, payload: unknown, options?: unknown): Promise<void> {
    enqueuedTestTasks.push({ taskName, payload, options });
  },
};

export type TestSdkFetchHandler = (
  url: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: string }
) => Promise<{
  ok: boolean;
  status: number;
  url?: string;
  redirected?: boolean;
  text: () => Promise<string>;
  json?: () => Promise<unknown>;
}>;

let activeSdkFetchHandler: TestSdkFetchHandler | null = null;

export function setActiveTestSdkFetchHandler(handler: TestSdkFetchHandler | null): void {
  activeSdkFetchHandler = handler;
}

export async function fetch(
  url: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: string }
) {
  if (!activeSdkFetchHandler) {
    throw new Error('LOCAL_TEST_SDK_FETCH_BLOCKED: Live outbound network calls are disabled in local tests.');
  }
  return activeSdkFetchHandler(url, options);
}

export function setActiveTestSdkRuntime(runtime: {
  db?: object;
  kv?: object;
}): void {
  if (runtime.db) {
    activeSdkDb = runtime.db;
  }
  if (runtime.kv) {
    activeSdkKv = runtime.kv;
  }
}

export const db = new Proxy({} as ReturnType<typeof createTgcloudSqliteClient>, {
  get(_target, prop, receiver) {
    const value = Reflect.get(activeSdkDb, prop, receiver);
    return typeof value === 'function' ? value.bind(activeSdkDb) : value;
  },
});

export const kv = new Proxy({} as ReturnType<typeof createTgcloudKvMock>, {
  get(_target, prop, receiver) {
    const value = Reflect.get(activeSdkKv, prop, receiver);
    return typeof value === 'function' ? value.bind(activeSdkKv) : value;
  },
});


