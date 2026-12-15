import { DatabaseSync } from 'node:sqlite';
import { noopLogger, type Logger } from './types.ts';

export type SqlValue = null | number | bigint | string | Uint8Array;

/**
 * The database operations JMigrate needs. It is asynchronous, so drivers for other databases
 * (e.g. PostgreSQL), which are asynchronous, can be supported in the future.
 */
export interface DatabaseConnection {
  /** Executes a single statement with positional `?` parameters. */
  execute(sql: string, args?: readonly SqlValue[]): Promise<void>;

  /** Executes a migration script, which might contain multiple statements. */
  executeScript(script: string): Promise<void>;

  /** Executes a query and returns all the rows. */
  query<T = Record<string, unknown>>(sql: string, args?: readonly SqlValue[]): Promise<T[]>;

  /** Runs the given block in a transaction. The transaction is rolled back if the block throws. */
  inTransaction<T>(block: () => Promise<T>): Promise<T>;

  /** Whether the error is a unique-constraint violation. */
  isUniqueViolation(error: unknown): boolean;

  close(): Promise<void>;
}

/**
 * The subset of `DatabaseSync` (from `node:sqlite`) that JMigrate uses.
 */
export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: SqlValue[]): unknown;
    all(...params: SqlValue[]): unknown[];
  };
  close(): void;
}

/**
 * Converts a database URL to a SQLite filename. Accepted formats:
 * `jdbc:sqlite:/path/to/file.db`, `sqlite:/path/to/file.db`, `sqlite:///path/to/file.db`,
 * `/path/to/file.db`, and `:memory:`.
 */
export function parseSqliteUrl(url: string): string {
  let path = url;
  if (path.startsWith('jdbc:sqlite:')) {
    path = path.slice('jdbc:sqlite:'.length);
  } else if (path.startsWith('sqlite:')) {
    path = path.slice('sqlite:'.length);
    if (path.startsWith('//')) {
      path = path.slice(2);
    }
  }

  if (path === '') {
    throw new Error(`Invalid SQLite database URL: ${url}`);
  }
  return path;
}

export class SqliteConnection implements DatabaseConnection {
  readonly db: SqliteDatabase;
  private readonly ownsDb: boolean;
  private readonly logger: Logger;

  /**
   * @param database Either a database URL (see {@link parseSqliteUrl}) or an opened database, e.g. `new DatabaseSync(...)`.
   *                 An opened database is not closed by {@link close}; its owner should close it.
   */
  constructor(database: string | SqliteDatabase, logger: Logger = noopLogger) {
    this.logger = logger;
    if (typeof database === 'string') {
      this.db = new DatabaseSync(parseSqliteUrl(database));
      this.ownsDb = true;
      // Wait for other processes' write transactions instead of failing immediately with SQLITE_BUSY.
      this.db.exec('PRAGMA busy_timeout = 5000');
    } else {
      this.db = database;
      this.ownsDb = false;
    }
  }

  async execute(sql: string, args: readonly SqlValue[] = []): Promise<void> {
    this.logger.info(`Executing: ${sql}`);
    this.db.prepare(sql).run(...args);
  }

  async executeScript(script: string): Promise<void> {
    this.logger.info(`Executing: ${script}`);
    // exec() executes all the statements in the script.
    this.db.exec(script);
  }

  async query<T = Record<string, unknown>>(sql: string, args: readonly SqlValue[] = []): Promise<T[]> {
    this.logger.info(`Executing query: ${sql}`);
    return this.db.prepare(sql).all(...args) as T[];
  }

  async inTransaction<T>(block: () => Promise<T>): Promise<T> {
    this.db.exec('BEGIN');
    try {
      const result = await block();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch (rollbackError) {
        this.logger.error('Unable to roll back the transaction', rollbackError);
      }
      throw e;
    }
  }

  isUniqueViolation(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }
    const { errcode, code } = error as { errcode?: unknown; code?: unknown };
    // node:sqlite exposes the extended result code. The primary code SQLITE_CONSTRAINT is 19.
    if (typeof errcode === 'number') {
      return (errcode & 0xff) === 19;
    }
    // Drivers that expose the result code's name, e.g. SQLITE_CONSTRAINT_UNIQUE.
    return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
  }

  async close(): Promise<void> {
    if (this.ownsDb) {
      this.db.close();
    }
  }
}
