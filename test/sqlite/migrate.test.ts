import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ExecutingDownScriptForbiddenError,
  JMigrate,
  LockTimeoutError,
  MigrationScriptError,
  migrate,
  type AlreadyMigratedScript,
  type MigrateOptions,
  type MigrateScript,
} from '../../src/index.ts';

const resources = fileURLToPath(new URL('../resources/sqlite/', import.meta.url));
const scriptDir = (name: string) => join(resources, name);

function assertSameScripts(scripts: MigrateScript[], alreadyMigratedScripts: AlreadyMigratedScript[]) {
  assert.equal(alreadyMigratedScripts.length, scripts.length);
  scripts.forEach((script, i) => {
    const migrated = alreadyMigratedScripts[i]!;
    assert.equal(migrated.id, script.id);
    assert.equal(migrated.up, script.up);
    assert.equal(migrated.down, script.down);
    assert.ok(migrated.appliedAt instanceof Date && !Number.isNaN(migrated.appliedAt.getTime()));
  });
}

/** Creates a JMigrate that is closed when the test ends. */
function open(t: TestContext, options: MigrateOptions): JMigrate {
  const jmigrate = new JMigrate(options);
  t.after(() => jmigrate.close());
  return jmigrate;
}

function tables(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      "SELECT group_concat(name, ',') AS names FROM (SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger') AND name LIKE 'jmigrate_%_%' AND name NOT LIKE 'jmigrate_already%' AND name NOT LIKE 'jmigrate_lock' ORDER BY name)",
    )
    .get() as { names: string | null };
  return row.names;
}

describe('SQLite', () => {
  let dir: string;
  let dbFile: string;
  let databaseUrl: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jmigrate_test'));
    dbFile = join(dir, 'test.db');
    databaseUrl = `jdbc:sqlite:${dbFile}`;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('migrate and auto rollback', async (t) => {
    await migrate({ database: databaseUrl, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: true });

    const jmigrate = open(t, {
      database: databaseUrl,
      scriptDir: scriptDir('testsql'),
      allowExecutingDownScripts: true,
    });
    const scripts = jmigrate.getMigrateScripts();
    assertSameScripts(scripts, await jmigrate.alreadyMigratedScriptService.getAll());

    // Simulate changing 2.sql
    await jmigrate.databaseConnection.execute(
      "UPDATE jmigrate_already_migrated_script SET up_script = 'something else' WHERE id = 2",
    );
    assert.equal((await jmigrate.alreadyMigratedScriptService.getAll())[1]!.up, 'something else');

    // The previous scripts are reverted, and the new scripts are applied.
    await jmigrate.migrate();
    assertSameScripts(scripts, await jmigrate.alreadyMigratedScriptService.getAll());
    assert.deepEqual(await jmigrate.databaseConnection.query('SELECT * FROM jmigrate_lock'), []); // no lock

    // Simulate changing 2.sql but disallowing rollback
    await jmigrate.databaseConnection.execute(
      "UPDATE jmigrate_already_migrated_script SET up_script = 'something else' WHERE id = 2",
    );
    await assert.rejects(
      migrate({ database: databaseUrl, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: false }),
      (e: unknown) => {
        assert.ok(e instanceof ExecutingDownScriptForbiddenError);
        assert.match(e.message, /2\.sql/);
        return true;
      },
    );
    // The lock is released even when the migration fails.
    assert.deepEqual(await jmigrate.databaseConnection.query('SELECT * FROM jmigrate_lock'), []);
  });

  test('migrating again is a no-op', async (t) => {
    const options = { database: databaseUrl, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: false };
    await migrate(options);
    const db = new DatabaseSync(dbFile);
    const before = db.prepare('SELECT * FROM jmigrate_already_migrated_script ORDER BY id').all();
    db.close();

    await migrate(options);
    const db2 = new DatabaseSync(dbFile);
    assert.deepEqual(db2.prepare('SELECT * FROM jmigrate_already_migrated_script ORDER BY id').all(), before);
    db2.close();
  });

  test('roll back removed scripts', async (t) => {
    await migrate({ database: databaseUrl, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: true });

    // Only 1.sql and 2.sql remain, so 3.sql must be reverted.
    const contents = ['1.sql', '2.sql'].map((f) => readScript('testsql', f));
    await migrate({ database: databaseUrl, scripts: contents, allowExecutingDownScripts: true });

    const db = new DatabaseSync(dbFile);
    const ids = db.prepare('SELECT id FROM jmigrate_already_migrated_script ORDER BY id').all().map((r) => r.id);
    assert.deepEqual(ids, [1, 2]);
    const columns = db.prepare('PRAGMA table_info(jmigrate_test_user)').all().map((r) => r.name);
    assert.deepEqual(columns, ['id', 'username', 'hashed_password']);
    db.close();
  });

  test('execute all statements in script', async (t) => {
    const jmigrate = open(t, {
      database: databaseUrl,
      scriptDir: scriptDir('multisql'),
      allowExecutingDownScripts: true,
    });
    await jmigrate.migrate();

    const db = new DatabaseSync(dbFile);
    try {
      assert.equal(tables(db), 'jmigrate_multi_first,jmigrate_multi_second,jmigrate_multi_trigger');
      // Both inserts in 2.sql are executed, and the trigger copies them.
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM jmigrate_multi_second').get()?.c, 2);

      // All the statements in the down scripts are executed as well.
      await jmigrate.databaseConnection.execute(
        "UPDATE jmigrate_already_migrated_script SET up_script = 'something else' WHERE id = 1",
      );
      await jmigrate.applyDown(await jmigrate.alreadyMigratedScriptService.getAll(), 0);
      assert.equal(tables(db), null);
    } finally {
      db.close();
    }
  });

  test('roll back failed script entirely', async (t) => {
    const jmigrate = open(t, {
      database: databaseUrl,
      scriptDir: scriptDir('failsql'),
      allowExecutingDownScripts: true,
    });
    await assert.rejects(jmigrate.migrate(), (e: unknown) => {
      assert.ok(e instanceof MigrationScriptError);
      assert.match(e.message, /the up script of 1\.sql/);
      assert.match(e.message, /no such table: jmigrate_fail_non_existent/);
      return true;
    });

    // SQLite supports transactional DDL, so the first CREATE TABLE is rolled back as well.
    const db = new DatabaseSync(dbFile);
    assert.equal(tables(db), null);
    db.close();
    assert.equal((await jmigrate.alreadyMigratedScriptService.getAll()).length, 0);
    assert.deepEqual(await jmigrate.databaseConnection.query('SELECT * FROM jmigrate_lock'), []);
  });

  test('accept an opened DatabaseSync and leave it open', async (t) => {
    const db = new DatabaseSync(dbFile);
    await migrate({ database: db, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: false });
    assert.equal(db.isOpen, true);
    assert.deepEqual(
      db.prepare('SELECT id FROM jmigrate_already_migrated_script ORDER BY id').all().map((r) => r.id),
      [1, 2, 3],
    );
    db.close();
  });

  test('accept an in-memory database', async (t) => {
    await migrate({ database: ':memory:', scriptDir: scriptDir('testsql'), allowExecutingDownScripts: false });
  });

  test('time out when the lock is held by another process', async (t) => {
    const jmigrate = open(t, {
      database: databaseUrl,
      scriptDir: scriptDir('testsql'),
      allowExecutingDownScripts: false,
      lockTimeoutInSeconds: 0.3,
    });
    jmigrate.lockService.retryIntervalInMillis = 50;
    await jmigrate.setUpIfNeeded();
    await jmigrate.lockService.acquireLock('another-process');

    await assert.rejects(jmigrate.migrate(), LockTimeoutError);
    assert.equal((await jmigrate.alreadyMigratedScriptService.getAll()).length, 0);
  });

  test('wait for the lock held by another process', async (t) => {
    const options = {
      database: databaseUrl,
      scriptDir: scriptDir('testsql'),
      allowExecutingDownScripts: false,
    };
    const other = open(t, options);
    await other.setUpIfNeeded();
    await other.lockService.acquireLock('another-process');

    const jmigrate = open(t, options);
    jmigrate.lockService.retryIntervalInMillis = 50;
    const migration = jmigrate.migrate();
    setTimeout(() => void other.lockService.releaseLock('another-process'), 200);
    await migration;

    assertSameScripts(jmigrate.getMigrateScripts(), await jmigrate.alreadyMigratedScriptService.getAll());
  });

  test('concurrent migrations apply each script once', async (t) => {
    const options = { database: databaseUrl, scriptDir: scriptDir('testsql'), allowExecutingDownScripts: false };
    const instances = [open(t, options), open(t, options), open(t, options)];
    for (const instance of instances) {
      instance.lockService.retryIntervalInMillis = 20;
    }
    await Promise.all(instances.map((i) => i.migrate()));

    assertSameScripts(instances[0]!.getMigrateScripts(), await instances[0]!.alreadyMigratedScriptService.getAll());
  });

  test('require scriptDir or scripts', () => {
    assert.throws(
      () => new JMigrate({ database: ':memory:', allowExecutingDownScripts: false } as never),
      /Either `scriptDir` or `scripts` must be provided/,
    );
  });

  test('get migrate scripts', () => {
    const jmigrate = new JMigrate({
      database: ':memory:',
      scriptDir: scriptDir('testsql'),
      allowExecutingDownScripts: false,
    });
    const scripts = jmigrate.getMigrateScripts();
    assert.equal(scripts.length, 3);

    assert.deepEqual(scripts[0], {
      id: 1,
      up: [
        'CREATE TABLE "jmigrate_test_user"',
        '(',
        '    id INTEGER PRIMARY KEY,',
        '    username TEXT NOT NULL,',
        '    hashed_password TEXT NOT NULL,',
        '    password_expired_at TIMESTAMP',
        ');',
      ].join('\n'),
      down: 'DROP TABLE "jmigrate_test_user";',
    });
    assert.deepEqual(scripts[1], {
      id: 2,
      up: 'ALTER TABLE "jmigrate_test_user" DROP COLUMN "password_expired_at";',
      down: 'ALTER TABLE "jmigrate_test_user" ADD COLUMN "password_expired_at" TIMESTAMP;',
    });
    assert.deepEqual(scripts[2], {
      id: 3,
      up: 'ALTER TABLE "jmigrate_test_user" ADD COLUMN "age" INT;',
      down: 'ALTER TABLE "jmigrate_test_user" DROP COLUMN "age";',
    });
  });
});

function readScript(dirName: string, file: string): string {
  return readFileSync(join(scriptDir(dirName), file), 'utf8');
}
