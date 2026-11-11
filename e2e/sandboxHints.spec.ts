import { expect, test } from '@playwright/test';
import { HINT_LIB } from '../server/sandboxHints.ts';
import { BENIGN, HOSTILE } from './hintCorpus.ts';

/**
 * `stripHints`, the shell's filter for resource hints, run by each engine's own HTML parser: what
 * it must remove is judged by a second parse of its output, so a parse that does not survive
 * serialisation fails here. Whether a browser then opens a connection is `sandbox.spec.ts`.
 */

/** Everything in a page that could contact a host on its own, looked for in a fresh parse. */
const FIND = `(function find(html, depth) {
  var found = [];
  var doc = new DOMParser().parseFromString(html, 'text/html');
  (function walk(root) {
    root.querySelectorAll('link,meta,base,iframe,template').forEach(function (el) {
      var n = el.localName;
      if (n === 'link' && /(^|\\s)(preconnect|dns-prefetch|preload|prefetch|prerender|modulepreload)(\\s|$)/i.test(el.getAttribute('rel') || '')) found.push('link');
      if (n === 'meta' && /^(refresh|link)$/i.test(el.getAttribute('http-equiv') || '')) found.push('meta');
      if (n === 'base') found.push('base');
      if (n === 'template') walk(el.content);
      if (n === 'iframe' && el.hasAttribute('srcdoc')) found.push.apply(found, find(el.getAttribute('srcdoc'), depth + 1));
    });
  })(doc);
  return found;
})`;

const run = (scripts: boolean) => `(function (input) {
  ${HINT_LIB}
  var out = stripHints(input, ${scripts}, ${scripts ? "'<script>/*guard*/</script>'" : "''"});
  var again = out === null ? null : stripHints(out, ${scripts}, ${scripts ? "'<script>/*guard*/</script>'" : "''"});
  return { out: out, again: again, left: out === null ? [] : ${FIND}(out, 0) };
})`;

test('the check itself sees a hint in the unfiltered corpus', async ({ page }) => {
  const seen = await Promise.all(
    Object.values(HOSTILE).map((html) => page.evaluate(`${FIND}(${JSON.stringify(html)}, 0)`)),
  );
  // Most inputs carry a live hint; the few that only hold one inside a comment, script or
  // textarea are inert on purpose.
  expect((seen as string[][]).filter((found) => found.length > 0).length).toBeGreaterThan(30);
});

for (const scripts of [false, true]) {
  test.describe(`stripHints, scripts ${scripts ? 'on' : 'off'}`, () => {
    for (const [name, html] of Object.entries(HOSTILE)) {
      test(`removes: ${name}`, async ({ page }) => {
        const r = await page.evaluate(`${run(scripts)}(${JSON.stringify(html)})`);
        const { out, again, left } = r as {
          out: string | null;
          again: string | null;
          left: string[];
        };
        expect(out, 'a refusal is allowed only for pages that cannot settle').not.toBeNull();
        expect(left).toEqual([]);
        expect(again).toBe(out);
      });
    }
    for (const [name, { html, keeps }] of Object.entries(BENIGN)) {
      test(`keeps: ${name}`, async ({ page }) => {
        const r = await page.evaluate(`${run(scripts)}(${JSON.stringify(html)})`);
        const { out, again } = r as { out: string; again: string };
        for (const part of keeps) expect(out).toContain(part);
        expect(again).toBe(out);
      });
    }
  });
}
