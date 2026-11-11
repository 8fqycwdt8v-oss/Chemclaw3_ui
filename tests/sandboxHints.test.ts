import { describe, expect, it } from 'vitest';
import { HINT_GUARD, HINT_LIB, HINT_RELS } from '../server/sandboxHints.ts';
import { renderSandboxShell } from '../server/sandbox.ts';
import { BENIGN, HOSTILE } from '../e2e/hintCorpus.ts';

/**
 * A smoke test of `stripHints` under happy-dom, whose parser is not spec-grade: the forms every
 * parser agrees on. The corpus is judged by each real engine in `e2e/sandboxHints.spec.ts`.
 */
const stripHints = new Function(`${HINT_LIB}; return stripHints;`)() as (
  html: string,
  scripts: boolean,
  prelude?: string,
) => string | null;

const AGREED = [
  'plain',
  'upper',
  'unquoted',
  'singleQuoted',
  'tokenList',
  'dnsPrefetch',
  'prefetch',
  'preloadFetch',
  'modulepreload',
  'inBody',
  'inTemplate',
  'baseHref',
  'metaRefresh',
];

describe('stripHints', () => {
  it.each(AGREED)('removes %s', (name) => {
    const out = stripHints(HOSTILE[name] as string, false);
    expect(out).not.toBeNull();
    expect(out).not.toMatch(/<link[^>]*(preconnect|dns-prefetch|prefetch|preload)/i);
    expect(out).not.toMatch(/<base|http-equiv="refresh"/i);
    expect(stripHints(out as string, false)).toBe(out);
  });

  it('keeps charts, tables and stylesheet links', () => {
    for (const name of ['chart', 'table', 'classNamedPreload']) {
      const { html, keeps } = BENIGN[name] as { html: string; keeps: string[] };
      const out = stripHints(html, true) as string;
      for (const part of keeps) expect(out).toContain(part);
    }
  });

  it('puts the prelude first in the head, once', () => {
    const prelude = '<script>/*guard*/</script>';
    const out = stripHints('<!doctype html><title>t</title><p>x</p>', true, prelude) as string;
    expect(out.startsWith('<!DOCTYPE html><html><head>' + prelude)).toBe(true);
    expect(stripHints(out, true, prelude)).toBe(out);
  });

  it('lists the same rels in the shell as the module', () => {
    const shell = renderSandboxShell('http://app.test');
    for (const rel of HINT_RELS) expect(shell).toContain(rel);
    expect(HINT_GUARD).toContain('function guard()');
  });
});
