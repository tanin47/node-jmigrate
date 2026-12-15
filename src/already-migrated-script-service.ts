import type { DatabaseConnection } from './database-connection.ts';
import type { AlreadyMigratedScript, MigrateScript } from './types.ts';

interface Row {
  id: number | bigint;
  up_script: string;
  down_script: string;
  applied_at: number | bigint | string;
}

function toDate(value: number | bigint | string): Date {
  if (typeof value === 'bigint') {
    return new Date(Number(value));
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return new Date(Number(value));
  }
  return new Date(value);
}

export class AlreadyMigratedScriptService {
  readonly connection: DatabaseConnection;

  constructor(connection: DatabaseConnection) {
    this.connection = connection;
  }

  async getAll(): Promise<AlreadyMigratedScript[]> {
    const rows = await this.connection.query<Row>(
      'SELECT id, up_script, down_script, applied_at FROM jmigrate_already_migrated_script ORDER BY id ASC',
    );
    return rows.map((row) => ({
      id: Number(row.id),
      up: row.up_script,
      down: row.down_script,
      appliedAt: toDate(row.applied_at),
    }));
  }

  async insert(script: MigrateScript): Promise<void> {
    // The timestamp is stored as epoch milliseconds, which is how the Java version (via sqlite-jdbc) stores it.
    await this.connection.execute(
      'INSERT INTO jmigrate_already_migrated_script (id, up_script, down_script, applied_at) VALUES (?, ?, ?, ?)',
      [script.id, script.up, script.down, Date.now()],
    );
  }

  async remove(script: AlreadyMigratedScript): Promise<void> {
    await this.connection.execute('DELETE FROM jmigrate_already_migrated_script WHERE id = ?', [script.id]);
  }
}
