import { AlreadyMigratedScriptService } from './already-migrated-script-service.ts';
import { SqliteConnection, type DatabaseConnection, type SqliteDatabase } from './database-connection.ts';
import { ExecutingDownScriptForbiddenError, JMigrateError, MigrationScriptError } from './errors.ts';
import { LockService } from './lock-service.ts';
import { parseMigrateScripts, readMigrateScripts } from './scripts.ts';
import { noopLogger, type AlreadyMigratedScript, type Logger, type MigrateScript } from './types.ts';

interface BaseMigrateOptions {
  /**
   * The target database: either a URL (e.g. `jdbc:sqlite:/path/to/file.db`, `sqlite:/path/to/file.db`,
   * or `/path/to/file.db`) or an opened `DatabaseSync` from `node:sqlite`.
   * JMigrate closes the database it opens from a URL. It doesn't close a database you pass in.
   */
  database: string | SqliteDatabase;

  /**
   * Whether to allow executing down scripts when a migration script has changed or was removed.
   * Recommendation: false for production and true for development.
   */
  allowExecutingDownScripts: boolean;

  /** Where to write logs. `console` works. Defaults to logging nothing. */
  logger?: Logger;

  /** How long to wait for the lock held by another process. Defaults to 10 seconds. */
  lockTimeoutInSeconds?: number;
}

export type MigrateOptions = BaseMigrateOptions &
  (
    | {
        /** The directory that contains the migration scripts: `1.sql`, `2.sql`, and so on. */
        scriptDir: string;
        scripts?: never;
      }
    | {
        /**
         * The contents of the migration scripts. The first element is `1.sql`, the second is `2.sql`, and so on.
         * Useful when the scripts are bundled into your app instead of being files on disk.
         */
        scripts: readonly string[];
        scriptDir?: never;
      }
  );

export class JMigrate implements AsyncDisposable {
  readonly databaseConnection: DatabaseConnection;
  readonly alreadyMigratedScriptService: AlreadyMigratedScriptService;
  readonly lockService: LockService;
  readonly allowExecutingDownScripts: boolean;
  private readonly loadScripts: () => MigrateScript[];
  private readonly logger: Logger;

  /** Migrates the database to the final state described by the migration scripts. */
  static async migrate(options: MigrateOptions): Promise<void> {
    const jmigrate = new JMigrate(options);
    try {
      await jmigrate.migrate();
    } finally {
      await jmigrate.close();
    }
  }

  constructor(options: MigrateOptions) {
    this.logger = options.logger ?? noopLogger;
    this.allowExecutingDownScripts = options.allowExecutingDownScripts;

    if (typeof options.scriptDir === 'string') {
      const scriptDir = options.scriptDir;
      this.loadScripts = () => readMigrateScripts(scriptDir);
    } else if (Array.isArray(options.scripts)) {
      const scripts = parseMigrateScripts(options.scripts);
      this.loadScripts = () => scripts;
    } else {
      throw new JMigrateError('Either `scriptDir` or `scripts` must be provided.');
    }

    this.databaseConnection = new SqliteConnection(options.database, this.logger);
    this.alreadyMigratedScriptService = new AlreadyMigratedScriptService(this.databaseConnection);
    this.lockService = new LockService(this.databaseConnection, this.logger);
    if (options.lockTimeoutInSeconds !== undefined) {
      this.lockService.timeoutInSeconds = options.lockTimeoutInSeconds;
    }
  }

  getMigrateScripts(): MigrateScript[] {
    return this.loadScripts();
  }

  async setUpIfNeeded(): Promise<void> {
    await this.databaseConnection.execute(`
      CREATE TABLE IF NOT EXISTS jmigrate_already_migrated_script
      (
          id          INT       NOT NULL PRIMARY KEY,
          up_script   TEXT      NOT NULL,
          down_script TEXT      NOT NULL,
          applied_at  TIMESTAMP NOT NULL
      )`);

    await this.databaseConnection.execute(`
      CREATE TABLE IF NOT EXISTS jmigrate_lock
      (
          locked      BOOL      NOT NULL UNIQUE,
          salt        TEXT      NOT NULL,
          acquired_at TIMESTAMP NOT NULL
      )`);
  }

  async migrate(): Promise<void> {
    await this.setUpIfNeeded();

    await this.lockService.lock(async () => {
      const migrateScripts = this.getMigrateScripts();
      const alreadyMigratedScripts = await this.alreadyMigratedScriptService.getAll();

      let startIndex = migrateScripts.length;
      for (let i = 0; i < migrateScripts.length; i++) {
        if (i >= alreadyMigratedScripts.length || alreadyMigratedScripts[i]!.up !== migrateScripts[i]!.up) {
          startIndex = i;
          break;
        }
      }

      await this.applyDown(alreadyMigratedScripts, startIndex);
      await this.applyUp(migrateScripts, startIndex);
    });
  }

  /** Executes the script and records it in a single transaction. A failed script is rolled back entirely. */
  private async executeScript(description: string, script: string, recordScript: () => Promise<void>): Promise<void> {
    try {
      await this.databaseConnection.inTransaction(async () => {
        await this.databaseConnection.executeScript(script);
        await recordScript();
      });
    } catch (e) {
      this.logger.error(`An error occurred while executing ${description}`, e);
      const message = e instanceof Error ? e.message : String(e);
      throw new MigrationScriptError(`Executing ${description} failed: ${message}`, { cause: e });
    }
  }

  async applyUp(migrateScripts: readonly MigrateScript[], startIndex: number): Promise<void> {
    for (let i = startIndex; i < migrateScripts.length; i++) {
      const migrateScript = migrateScripts[i]!;
      this.logger.info(`Applying the up script of ${migrateScript.id}.sql`);
      await this.executeScript(`the up script of ${migrateScript.id}.sql`, migrateScript.up, () =>
        this.alreadyMigratedScriptService.insert(migrateScript),
      );
      this.logger.info(`Applied the up script of ${migrateScript.id}.sql`);
    }
  }

  async applyDown(alreadyMigratedScripts: readonly AlreadyMigratedScript[], leastRollbackedIndex: number): Promise<void> {
    for (let i = alreadyMigratedScripts.length - 1; i >= leastRollbackedIndex; i--) {
      if (!this.allowExecutingDownScripts) {
        const scriptFilename = `${alreadyMigratedScripts[leastRollbackedIndex]!.id}.sql`;
        throw new ExecutingDownScriptForbiddenError(
          `${scriptFilename} has changed, but executing down scripts is forbidden (\`allowExecutingDownScripts\` is false).` +
            ` In production, \`allowExecutingDownScripts\` should be false. You can fix it by either reverting ${scriptFilename} or modifying the database table \`jmigrate_already_migrated_script\`.` +
            ' In development, you should set `allowExecutingDownScripts` to true. See more: https://github.com/tanin47/node-jmigrate#how-to-use-it',
        );
      }

      const alreadyMigratedScript = alreadyMigratedScripts[i]!;
      this.logger.info(`Applying the down script of ${alreadyMigratedScript.id}.sql (previous version)`);
      await this.executeScript(
        `the down script of ${alreadyMigratedScript.id}.sql (previous version)`,
        alreadyMigratedScript.down,
        () => this.alreadyMigratedScriptService.remove(alreadyMigratedScript),
      );
      this.logger.info(`Applied the down script of ${alreadyMigratedScript.id}.sql (previous version)`);
    }
  }

  async close(): Promise<void> {
    await this.databaseConnection.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

/** Migrates the database to the final state described by the migration scripts. */
export function migrate(options: MigrateOptions): Promise<void> {
  return JMigrate.migrate(options);
}
