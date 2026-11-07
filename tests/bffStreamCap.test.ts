// @vitest-environment node

/**
 * The BFF's own cap on `GET /events` streams per signed-in session: the service cannot tell this
 * process's tabs apart, so a page that opens them without end is refused here, with a 429 that
 * carries no `Retry-After` (the request limiter's word) and says what it is in a header.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_EVENT_STREAMS_PER_SESSION } from '../server/app.ts';
import { Browser, startStack } from './bffHarness.ts';
import type { Stack } from './bffHarness.ts';

const CSRF = { 'x-chemclaw-csrf': '1' };
const CAP = MAX_EVENT_STREAMS_PER_SESSION;

let stack: Stack;

beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack.stop();
});

const cookieOf = (browser: Browser): string =>
  [...browser.cookies(stack.origin)].map(([k, c]) => `${k}=${c.value}`).join('; ');

async function signedIn(name = 'alice'): Promise<string> {
  const browser = new Browser();
  await stack.signIn(name, '/', browser);
  return cookieOf(browser);
}

/** Open `GET /api/events`; the stream stays open until `abort`. */
async function open(cookie: string, path = '/api/events') {
  const controller = new AbortController();
  const res = await fetch(`${stack.bffUrl}${path}`, {
    headers: { cookie, accept: 'text/event-stream', ...CSRF },
    signal: controller.signal,
  });
  return { res, abort: () => controller.abort() };
}

const settled = (): Promise<void> => vi.waitFor(() => expect(stack.core.openStreams).toBe(0));

describe('the per-session cap on the user stream', () => {
  it('admits the cap and refuses the next without Retry-After, saying why in a header', async () => {
    const cookie = await signedIn();
    const held = [];
    for (let i = 0; i < CAP; i += 1) {
      const stream = await open(cookie);
      expect(stream.res.status).toBe(200);
      held.push(stream);
    }
    const over = await open(cookie);
    expect(over.res.status).toBe(429);
    expect(over.res.headers.get('x-chemclaw-stream-cap')).toBe('1');
    expect(over.res.headers.get('retry-after')).toBeNull();
    // Refused before it reached the service.
    expect(stack.core.openStreams).toBe(CAP);

    for (const stream of held) stream.abort();
    await settled();
  });

  it('gives the slot back when a stream is abandoned, however many times that happens', async () => {
    const cookie = await signedIn();
    // Twice the cap, one at a time: a leak of one slot per abandoned stream would refuse the 7th.
    for (let i = 0; i < CAP * 2; i += 1) {
      const stream = await open(cookie);
      expect(stream.res.status, `stream ${i + 1}`).toBe(200);
      stream.abort();
      await settled();
    }
    const again = await open(cookie);
    expect(again.res.status).toBe(200);
    again.abort();
    await settled();
  });

  it('gives all of them back at once, and the next is admitted', async () => {
    const cookie = await signedIn();
    const held = [];
    for (let i = 0; i < CAP; i += 1) held.push(await open(cookie));
    for (const stream of held) stream.abort();
    await settled();
    const next = await open(cookie);
    expect(next.res.status).toBe(200);
    next.abort();
    await settled();
  });

  it('counts each session by itself', async () => {
    const mine = await signedIn('alice');
    const theirs = await signedIn('bob');
    const held = [];
    for (let i = 0; i < CAP; i += 1) held.push(await open(mine));
    expect((await open(mine)).res.status).toBe(429);
    const other = await open(theirs);
    expect(other.res.status).toBe(200);
    other.abort();
    for (const stream of held) stream.abort();
    await settled();
  });

  it('counts a conversation’s stream too, and gives back the slot of one given up on before it was answered', async () => {
    const cookie = await signedIn();
    const held = [];
    for (let i = 0; i < CAP; i += 1) held.push(await open(cookie));
    // The per-conversation stream counts toward the same account total.
    const sid = 'a'.repeat(32);
    const conversation = await open(cookie, `/api/sessions/${sid}/events`);
    expect(conversation.res.status).toBe(429);
    for (const stream of held) stream.abort();
    await settled();

    // A request given up on before the service has answered it: its slot still comes back.
    stack.core.delayMs = 300;
    const arrived = stack.core.seen.length;
    try {
      for (let i = 0; i < CAP * 2; i += 1) {
        const controller = new AbortController();
        const pending = fetch(`${stack.bffUrl}/api/events`, {
          headers: { cookie, accept: 'text/event-stream', ...CSRF },
          signal: controller.signal,
        }).catch(() => undefined);
        // Given up on once the service has received it and is holding its answer.
        await vi.waitFor(() => expect(stack.core.seen.length).toBe(arrived + i + 1));
        controller.abort();
        await pending;
      }
    } finally {
      stack.core.delayMs = 0;
    }
    // The stand-in service counts a stream it opens after its client is gone and never hears it
    // close; what is asserted is the BFF's count, through the next admission.
    await vi.waitFor(() => expect(stack.core.pending).toBe(0));
    stack.core.openStreams = 0;
    const after = await open(cookie);
    expect(after.res.status).toBe(200);
    after.abort();
    await settled();
  });
});
