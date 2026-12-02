import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { BindParams, Database as SqlJsDatabase, SqlJsStatic, SqlValue } from "sql.js";

const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js/dist/sql-wasm-inline.js") as (
  config?: unknown,
) => Promise<SqlJsStatic>;

let sqlStaticPromise: Promise<SqlJsStatic> | null = null;

function getSqlStatic(): Promise<SqlJsStatic> {
  if (!sqlStaticPromise) {
    sqlStaticPromise = initSqlJs();
  }
  return sqlStaticPromise;
}

export interface PreparedStatement {
  run(...args: unknown[]): void;
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}

export interface Db {
  exec(sql: string): void;
  prepare(sql: string): PreparedStatement;
  close(): void;
}

const SCHEMA = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    balance INTEGER NOT NULL CHECK (balance >= 0),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'REJECTED', 'FAILED')),
    idempotency_key TEXT NOT NULL,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, idempotency_key)
  );

  CREATE INDEX IF NOT EXISTS idx_payments_user_id ON payments(user_id);
  CREATE INDEX IF NOT EXISTS idx_payments_reference ON payments(reference);
`;

function normalizeParams(args: unknown[]): BindParams | undefined {
  if (args.length === 0) {
    return undefined;
  }

  if (
    args.length === 1 &&
    typeof args[0] === "object" &&
    args[0] !== null &&
    !Array.isArray(args[0]) &&
    !(args[0] instanceof Uint8Array)
  ) {
    const raw = args[0] as Record<string, unknown>;
    const mapped: Record<string, SqlValue> = {};
    for (const [key, value] of Object.entries(raw)) {
      const prefixedKey =
        key.startsWith("@") || key.startsWith(":") || key.startsWith("$")
          ? key
          : `@${key}`;
      mapped[prefixedKey] = (value ?? null) as SqlValue;
    }
    return mapped;
  }

  return args.map((value) => (value ?? null) as SqlValue);
}

class SqlJsWrapper implements Db {
  private inTransaction = false;
  private closed = false;

  constructor(
    private readonly raw: SqlJsDatabase,
    private readonly dbPath: string,
  ) {}

  private persist(): void {
    if (this.dbPath === ":memory:" || this.closed) {
      return;
    }
    const data = this.raw.export();
    fs.writeFileSync(this.dbPath, Buffer.from(data));
  }

  exec(sql: string): void {
    const normalized = sql.trim().replace(/;+$/, "").toUpperCase();
    this.raw.exec(sql);

    if (normalized === "BEGIN" || normalized === "BEGIN IMMEDIATE" || normalized === "BEGIN EXCLUSIVE") {
      this.inTransaction = true;
    } else if (normalized === "COMMIT" || normalized === "END") {
      this.inTransaction = false;
      this.persist();
    } else if (normalized === "ROLLBACK") {
      this.inTransaction = false;
    }
  }

  prepare(sql: string): PreparedStatement {
    return {
      run: (...args: unknown[]) => {
        const stmt = this.raw.prepare(sql);
        try {
          const params = normalizeParams(args);
          if (params !== undefined) {
            stmt.bind(params);
          }
          stmt.step();
        } finally {
          stmt.free();
        }
        if (!this.inTransaction) {
          this.persist();
        }
      },
      get: (...args: unknown[]) => {
        const stmt = this.raw.prepare(sql);
        try {
          const params = normalizeParams(args);
          if (params !== undefined) {
            stmt.bind(params);
          }
          if (!stmt.step()) {
            return undefined;
          }
          return stmt.getAsObject();
        } finally {
          stmt.free();
        }
      },
      all: (...args: unknown[]) => {
        const stmt = this.raw.prepare(sql);
        try {
          const params = normalizeParams(args);
          if (params !== undefined) {
            stmt.bind(params);
          }
          const rows: Record<string, SqlValue>[] = [];
          while (stmt.step()) {
            rows.push(stmt.getAsObject());
          }
          return rows;
        } finally {
          stmt.free();
        }
      },
    };
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.persist();
    this.raw.close();
    this.closed = true;
  }
}

export async function createDatabase(dbPath: string = ":memory:"): Promise<Db> {
  const SQL = await getSqlStatic();

  let initialData: Uint8Array | undefined;
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(dbPath)) {
      initialData = fs.readFileSync(dbPath);
    }
  }

  const rawDb = initialData ? new SQL.Database(initialData) : new SQL.Database();
  const db = new SqlJsWrapper(rawDb, dbPath);
  db.exec(SCHEMA);
  return db;
}

export function defaultDbPath(): string {
  // Sur Vercel, seul /tmp est accessible en écriture (stockage éphémère de démonstration).
  if (process.env.VERCEL) {
    return path.join("/tmp", "app.db");
  }
  return path.join(process.cwd(), "data", "app.db");
}
