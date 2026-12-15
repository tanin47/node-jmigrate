export class JMigrateError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ExecutingDownScriptForbiddenError extends JMigrateError {}

export class LockTimeoutError extends JMigrateError {}

export class MigrationScriptError extends JMigrateError {}
