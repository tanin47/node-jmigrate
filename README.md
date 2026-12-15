JMigrate: database schema change management for Node apps
===========================================================

JMigrate is a simple and reliable library for managing database schema changes in Node. It is the Node port of
[JMigrate for Java](https://github.com/tanin47/jmigrate).

It is excellent for desktop and small server applications given the below characteristics:
- 📦 Zero dependencies. SQLite support uses Node's built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html).
- 📝 Simple database migration scripts with numbering from 1.sql, 2.sql, and so on.
- 🔄 Load the scripts from a directory, or pass their contents directly (e.g. when they're bundled into your app).
- 🔒 Support multi-instances with robust and reliable lock mechanism.
- ⚡ No separate CLI execution. You can run JMigrate when your application starts. It's simple to use.
- 🤝 Compatible with the database tables of JMigrate for Java.

### Supported Databases

| Database      | Status         |
|---------------|----------------|
| SQLite        | ✅ Supported    |
| PostgreSQL    | 🔜 Coming Soon |
| MySQL         | 🔜 Coming Soon |
| MariaDB       | 🔜 Coming Soon |

Requires Node.js 22.13 or later (for `node:sqlite`).


Recommended Development Practice
---------------------------------

JMigrate is a painless and low-headache way of managing database schema changes. It enforces that your schema changes are tracked by git.

When an engineer gets a new version of the source code and runs the app, their database schemas are automatically updated.
In dev, we recommend setting `allowExecutingDownScripts` to true, so engineers aren't blocked when the down scripts (or revert scripts) need to be executed.

When the code is deployed to production, the database schemas are updated automatically. In prod, we strongly recommend
setting `allowExecutingDownScripts` to false in order to ensure there's no data loss. Once a migration script is deployed,
you should never modify it. If you need to make a schema change or revert the previous schema change, then you should
make a new migration script for that.


How to use it
---------------

```
npm install node-jmigrate
```

Then, put your migration scripts in a directory, e.g. `./migrations`.
Your scripts should be numbered as follows: `1.sql`, `2.sql`, `3.sql`, and so on.

Each migration script consists of 2 sections: up and down. The structure should look like below:

```sql
# --- !Ups

CREATE TABLE "user"
(
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    hashed_password TEXT NOT NULL,
    password_expired_at TIMESTAMP
);

# --- !Downs

DROP TABLE "user";
```

A script may contain multiple statements. Each script is executed in a transaction, so a script that fails midway is rolled back entirely.

Then, when your app starts, call JMigrate to migrate your database:

```ts
import { fileURLToPath } from 'node:url';
import { migrate } from 'node-jmigrate';

await migrate({
  // The target database. It can be a URL, e.g. `jdbc:sqlite:/path/to/file.db`, `sqlite:/path/to/file.db`,
  // or a file path, e.g. `/path/to/file.db`. It can also be an opened `DatabaseSync` from `node:sqlite`.
  database: 'sqlite:/path/to/app.db',
  // The directory of the migration scripts.
  scriptDir: fileURLToPath(new URL('./migrations', import.meta.url)),
  // Whether to allow executing down scripts. Recommendation: false for production and true for development.
  allowExecutingDownScripts: false,
});
```

JMigrate will automatically migrate the database schema to the final state.

If `allowExecutingDownScripts` is false (recommended for production), and the down scripts need to be executed, an `ExecutingDownScriptForbiddenError` will be thrown.

### Options

| Option                      | Description |
|-----------------------------|-------------|
| `database`                  | A SQLite URL or file path, or an opened `DatabaseSync`. JMigrate closes the database it opens from a URL, but it doesn't close a `DatabaseSync` you pass in. |
| `scriptDir`                 | The directory that contains `1.sql`, `2.sql`, and so on. |
| `scripts`                   | Instead of `scriptDir`: the contents of the scripts as an array of strings. The first element is `1.sql`, the second is `2.sql`, and so on. Useful when the scripts are bundled into your app (e.g. with a bundler or a single executable application). |
| `allowExecutingDownScripts` | Whether to allow executing down scripts. |
| `logger`                    | Where to write logs. `console` works. Defaults to logging nothing. |
| `lockTimeoutInSeconds`      | How long to wait for the lock held by another process. Defaults to 10 seconds. |

### Using an existing database connection

```ts
import { DatabaseSync } from 'node:sqlite';
import { migrate } from 'node-jmigrate';

const db = new DatabaseSync('/path/to/app.db');
await migrate({ database: db, scriptDir: './migrations', allowExecutingDownScripts: false });
// `db` is still open and ready to use.
```

### Errors

All errors extend `JMigrateError`.

| Error                               | When |
|-------------------------------------|------|
| `ExecutingDownScriptForbiddenError` | A migration script has changed (or was removed), and `allowExecutingDownScripts` is false. |
| `MigrationScriptError`              | A migration script failed. The script is rolled back entirely. The original error is the `cause`. |
| `LockTimeoutError`                  | The lock couldn't be acquired within `lockTimeoutInSeconds`. |


How it works
-------------

JMigrate creates 2 database tables to manage the state of the database: `jmigrate_already_migrated_script`
and `jmigrate_lock`.

Then, it checks the current set of scripts against the state in the database tables.

If the state is considered "dirty", then it will rollback to point where the state is clean and
re-apply the later migration scripts. Then, the final state will be considered clean again.

For example, if you modify `5.sql`, it'll see that `5.sql` doesn't match what was previously
applied as `5.sql`. It'll rollback until `4.sql` (exclusive) and apply the migration scripts from `5.sql`.

Generally, you should never modify prior migration scripts if they have been deployed to production where
`allowExecutingDownScripts` is false. We emphasize again that `allowExecutingDownScripts` should be false in production.

If you accidentally modify a prior migration script, we recommend reverting the modification and re-deploy.

If you really want the modification, then you will need to modify the record in `jmigrate_already_migrated_script` to
match your modified script.

Each migration script and its record in `jmigrate_already_migrated_script` are executed in a single transaction.

Only one JMigrate runs at a time. JMigrate holds a lock by inserting a row into `jmigrate_lock` and retries every second
while another process holds it. If a process crashes while holding the lock, clear the table `jmigrate_lock`.


How to develop
---------------

```
npm install
npm run typecheck
npm test
```

The tests are written in TypeScript and run directly by Node's test runner using Node's built-in type stripping.


How to release a new version
-----------------------------

1. Set a new version in `package.json` (e.g. `npm version 0.2.0 --no-git-tag-version`) and merge.
2. Create a new GitHub release with the tag `X.Y.Z`, e.g. `0.2.0`. The `publish` workflow publishes the package to npm.
   It requires the repository secret `NPM_TOKEN`.

To publish manually, run `npm publish`. `prepublishOnly` typechecks, tests, and builds the package beforehand.
