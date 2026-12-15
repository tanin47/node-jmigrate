export interface MigrateScript {
  readonly id: number;
  readonly up: string;
  readonly down: string;
}

export interface AlreadyMigratedScript {
  readonly id: number;
  readonly up: string;
  readonly down: string;
  readonly appliedAt: Date;
}

export interface Logger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export const noopLogger: Logger = {
  info() {},
  error() {},
};
