/** Base class of all the errors thrown by JMigrate. */
export class JMigrateError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * Thrown when a migration script has changed (or was removed), so its down script needs to be executed,
 * but `allowExecutingDownScripts` is false.
 */
export class ExecutingDownScriptForbiddenError extends JMigrateError {}

/** Thrown when the lock in `jmigrate_lock` cannot be acquired within the timeout. */
export class LockTimeoutError extends JMigrateError {}

/** Thrown when executing a migration script fails. The failed script is rolled back entirely. */
export class MigrationScriptError extends JMigrateError {}
