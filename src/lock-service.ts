import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DatabaseConnection } from './database-connection.ts';
import { LockTimeoutError } from './errors.ts';
import { noopLogger, type Logger } from './types.ts';

export class LockService {
  readonly connection: DatabaseConnection;
  timeoutInSeconds = 10;
  retryIntervalInMillis = 1000;
  private readonly logger: Logger;

  constructor(connection: DatabaseConnection, logger: Logger = noopLogger) {
    this.connection = connection;
    this.logger = logger;
  }

  async lock<T>(process: () => Promise<T>): Promise<T> {
    const salt = randomUUID();
    await this.acquireLock(salt);
    try {
      return await process();
    } finally {
      await this.releaseLock(salt);
    }
  }

  async acquireLock(salt: string): Promise<void> {
    this.logger.info('Acquiring lock for JMigrate');
    const deadline = Date.now() + this.timeoutInSeconds * 1000;
    while (true) {
      if (Date.now() > deadline) {
        throw new LockTimeoutError(
          'Unable to acquire the lock for JMigrate. If you are certain no process is running, please clear the table `jmigrate_lock` and try again.',
        );
      }

      try {
        await this.connection.execute('INSERT INTO jmigrate_lock (locked, salt, acquired_at) VALUES (?, ?, ?)', [
          1,
          salt,
          Date.now(),
        ]);
        break;
      } catch (e) {
        if (this.connection.isUniqueViolation(e)) {
          this.logger.info(`Unable to acquire the lock for JMigrate. Sleeping for ${this.retryIntervalInMillis}ms...`);
          await sleep(this.retryIntervalInMillis);
        } else {
          throw e;
        }
      }
    }
    this.logger.info('Acquired lock for JMigrate');
  }

  async releaseLock(salt: string): Promise<void> {
    this.logger.info('Releasing lock for JMigrate');
    await this.connection.execute('DELETE FROM jmigrate_lock WHERE salt = ?', [salt]);
    this.logger.info('Released lock for JMigrate');
  }
}
