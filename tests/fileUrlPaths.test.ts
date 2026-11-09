// @vitest-environment node
/**
 * A filesystem path made from `import.meta.url` is decoded, never the raw `.pathname`.
 *
 * `new URL('./client', import.meta.url).pathname` keeps the URL's percent-encoding, so under an
 * install path with a space (`/Volumes/Mac Mini External Documents/…`) it names a directory that
 * does not exist: the BFF served no client and a spawned child could not find its entry file.
 * `fileURLToPath` is the tool where the code only ever runs under Node; `server/config.ts` is also
 * imported by tests under happy-dom, where `import.meta.url` is an `http:` URL that
 * `fileURLToPath` refuses, so it decodes the pathname instead. As an invariant over the tree
 * rather than a pin on the two sites that exposed it.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIRECTORIES = ['server', 'scripts', 'tests', 'e2e', 'shared'];
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files(path, out);
    else if (SOURCE.test(entry)) out.push(path);
  }
  return out;
}

describe('a filesystem path made from import.meta.url', () => {
  it('is decoded, never the raw .pathname', () => {
    const offenders = DIRECTORIES.flatMap((dir) => files(join(ROOT, dir))).filter((file) =>
      /(?<!decodeURIComponent\()new URL\([^)]*import\.meta\.url\s*\)\.pathname/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    // This file quotes the pattern in its own prose.
    expect(offenders.filter((file) => !file.endsWith('fileUrlPaths.test.ts'))).toEqual([]);
  });
});
