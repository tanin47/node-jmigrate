/** A migration script loaded from `N.sql`. */
export interface MigrateScript {
  readonly id: number;
  readonly up: string;
  readonly down: string;
}

/** A migration script that has been applied and recorded in `jmigrate_already_migrated_script`. */
export interface AlreadyMigratedScript {
  readonly id: number;
  readonly up: string;
  readonly down: string;
  readonly appliedAt: Date;
}

/**
 * The logger JMigrate writes to. `console` satisfies this interface.
 * By default, JMigrate logs nothing.
 */
export interface Logger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export const noopLogger: Logger = {
  info() {},
  error() {},
};
