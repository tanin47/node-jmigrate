import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { extractUpAndDownScripts, parseSqliteUrl, SqliteConnection } from '../src/index.ts';

describe('extractUpAndDownScripts', () => {
  test('split the up and down sections', () => {
    const content = [
      'ignored before the markers',
      '#--- !Ups   ',
      '',
      'CREATE TABLE a (id INT);   ',
      'CREATE TABLE b (id INT);',
      '',
      '  #   ---   !Downs',
      'DROP TABLE b;',
      'DROP TABLE a;',
      '',
    ].join('\r\n');

    assert.deepEqual(extractUpAndDownScripts(content), {
      up: 'CREATE TABLE a (id INT);\nCREATE TABLE b (id INT);',
      down: 'DROP TABLE b;\nDROP TABLE a;',
    });
  });

  test('empty sections', () => {
    assert.deepEqual(extractUpAndDownScripts('# --- !Ups\n# --- !Downs\n'), { up: '', down: '' });
    assert.deepEqual(extractUpAndDownScripts(''), { up: '', down: '' });
  });
});

describe('parseSqliteUrl', () => {
  test('accepted formats', () => {
    assert.equal(parseSqliteUrl('jdbc:sqlite:/tmp/a.db'), '/tmp/a.db');
    assert.equal(parseSqliteUrl('sqlite:/tmp/a.db'), '/tmp/a.db');
    assert.equal(parseSqliteUrl('sqlite:///tmp/a.db'), '/tmp/a.db');
    assert.equal(parseSqliteUrl('sqlite:relative/a.db'), 'relative/a.db');
    assert.equal(parseSqliteUrl('/tmp/a.db'), '/tmp/a.db');
    assert.equal(parseSqliteUrl(':memory:'), ':memory:');
    assert.equal(parseSqliteUrl('jdbc:sqlite::memory:'), ':memory:');
  });

  test('reject an empty path', () => {
    assert.throws(() => parseSqliteUrl('jdbc:sqlite:'), /Invalid SQLite database URL/);
    assert.throws(() => parseSqliteUrl(''), /Invalid SQLite database URL/);
  });
});

describe('SqliteConnection.isUniqueViolation', () => {
  const connection = new SqliteConnection(':memory:');

  test('detect node:sqlite constraint errors', async () => {
    await connection.execute('CREATE TABLE t (a INT UNIQUE)');
    await connection.execute('INSERT INTO t VALUES (1)');
    const error = await connection.execute('INSERT INTO t VALUES (1)').catch((e: unknown) => e);
    assert.equal(connection.isUniqueViolation(error), true);

    const otherError = await connection.execute('INSERT INTO missing VALUES (1)').catch((e: unknown) => e);
    assert.equal(connection.isUniqueViolation(otherError), false);
  });

  test('detect errors with a result code name', () => {
    assert.equal(connection.isUniqueViolation({ code: 'SQLITE_CONSTRAINT_UNIQUE' }), true);
    assert.equal(connection.isUniqueViolation({ code: 'SQLITE_BUSY' }), false);
    assert.equal(connection.isUniqueViolation(null), false);
  });
});
