import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MigrateScript } from './types.ts';

const UP_MARKER = /^#\s*---\s*!Ups$/;
const DOWN_MARKER = /^#\s*---\s*!Downs$/;

/** Splits the content of a migration script into its up and down sections. */
export function extractUpAndDownScripts(content: string): { up: string; down: string } {
  let up = '';
  let down = '';
  let current: 'none' | 'up' | 'down' = 'none';

  for (const line of content.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (UP_MARKER.test(trimmed)) {
      current = 'up';
    } else if (DOWN_MARKER.test(trimmed)) {
      current = 'down';
    } else if (current === 'up') {
      up += line.trimEnd() + '\n';
    } else if (current === 'down') {
      down += line.trimEnd() + '\n';
    }
  }

  return { up: up.trim(), down: down.trim() };
}

/** Parses migration scripts from their contents. The first element is 1.sql, the second is 2.sql, and so on. */
export function parseMigrateScripts(contents: readonly string[]): MigrateScript[] {
  return contents.map((content, index) => ({ id: index + 1, ...extractUpAndDownScripts(content) }));
}

/** Reads `1.sql`, `2.sql`, and so on from the directory until the next number is missing. */
export function readMigrateScripts(scriptDir: string): MigrateScript[] {
  const contents: string[] = [];
  for (let id = 1; ; id++) {
    let content: string;
    try {
      content = readFileSync(join(scriptDir, `${id}.sql`), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        break;
      }
      throw e;
    }
    contents.push(content);
  }
  return parseMigrateScripts(contents);
}
