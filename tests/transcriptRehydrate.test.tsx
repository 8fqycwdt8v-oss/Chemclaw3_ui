/**
 * Pulling a transcript the server has but this browser does not.
 *
 * The guard is `sessionOrigin === 'server'`, and it is load-bearing rather than tidy. Warming
 * gives a brand-new local conversation a session id before its first message — which is exactly
 * "has a session, has no messages", the other half of this effect's condition. Without the origin
 * check, every warmed conversation would fire a `GET /messages` for a session created milliseconds
 * earlier, and a 401 or a 500 would raise a warn banner on a conversation nobody has used yet.
 */

import { anyBanner } from './turnProbes.ts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useChatStore, newConversation } from '../src/state/chatStore.ts';
import { AuthGate } from '../src/auth/AuthContext.tsx';
import { AppShell } from '../src/App.tsx';
import { stubFetch } from './helpers.ts';

const SID = 'a'.repeat(32);

const TRANSCRIPT = [
  { index: 0, role: 'user', text: 'What did we decide about the ligand?', tool_calls: [] },
  {
    index: 1,
    role: 'assistant',
    text: 'BrettPhos, at 1.2 equiv base.',
    // The service sends these on every message. The client's type did not declare them, so a
    // transcript read back from the server used to arrive with the agent's work stripped out.
    tool_calls: [
      { tool: 'gather_evidence', arguments: '{"query":"BrettPhos"}', result: '3 notes' },
      { tool: 'predict_pka', arguments: '{"smiles":"CCO"}', result: null },
    ],
  },
];

/** A conversation with a session and no messages — the shape both cases share. */
const seed = (sessionOrigin: 'local' | 'server') => {
  const conversation = { ...newConversation(), sessionId: SID, sessionOrigin };
  useChatStore.setState({
    conversations: { [conversation.id]: conversation },
    order: [conversation.id],
    activeId: conversation.id,
  });
  return conversation.id;
};

let restore: (() => void) | null = null;

const renderShell = (conversationId: string) =>
  render(
    <MemoryRouter>
      <AuthGate>
        <AppShell conversationId={conversationId} />
      </AuthGate>
    </MemoryRouter>,
  );

/** Only the transcript read, not the health poll or the session list. */
const transcriptReads = (calls: { url: string; init?: RequestInit }[]) =>
  calls.filter((c) => c.url.includes(`/sessions/${SID}/messages`) && c.init?.method !== 'POST');

beforeEach(() => {
  cleanup();
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    drafts: {},
    turns: {},
    budgetLocked: {},
    accountLock: false,
    heldSends: {},
    banners: {},
    accountBanner: null,
    jobFeed: [],
  });
});

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

describe('transcript rehydrate', () => {
  it('reads the messages of a session that came from the server', async () => {
    const stub = stubFetch((url) =>
      url.includes('/messages')
        ? new Response(JSON.stringify(TRANSCRIPT), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );
    restore = stub.restore;

    renderShell(seed('server'));

    expect(await screen.findByText('BrettPhos, at 1.2 equiv base.')).toBeTruthy();
  });

  it('rebuilds the agent’s work from the tool calls the transcript carries', async () => {
    const stub = stubFetch((url) =>
      url.includes('/messages')
        ? new Response(JSON.stringify(TRANSCRIPT), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );
    restore = stub.restore;

    const cid = seed('server');
    renderShell(cid);
    await screen.findByText('BrettPhos, at 1.2 equiv base.');

    const assistant = useChatStore
      .getState()
      .conversations[cid]?.messages.find((m) => m.role === 'assistant');
    if (assistant?.role !== 'assistant') throw new Error('no assistant message');

    expect(assistant.trace.map((e) => e.toolCall?.tool)).toEqual([
      'gather_evidence',
      'predict_pka',
    ]);
    // A transcript is written after the turn, so no call in it can still be running — but a stored
    // `result` of null is not `failed` either. The service's own `TranscriptToolCall` docstring
    // says it means the pairing is incomplete, "a turn that failed mid-call, or a call whose
    // result row was pruned", and asks a surface to render "this ran and we do not know how it
    // ended". Retention deleting a row months later is not the tool raising, and in a record a
    // chemist may read as evidence the two must not be collapsed.
    expect(assistant.trace[0]?.toolCall?.result).toBe('3 notes');
    expect(assistant.trace[1]?.toolCall?.unresolved).toBe(true);
    expect(assistant.trace[1]?.toolCall?.failed).toBeUndefined();
    expect(assistant.trace[1]?.toolCall?.result).toBeUndefined();
  });

  it('names a restored conversation after what was actually asked in it', async () => {
    // `GET /sessions` carries no title — the server mints a session before anyone has spoken — so
    // every conversation restored from another device arrived as "Earlier conversation".
    const stub = stubFetch((url) =>
      url.includes('/messages')
        ? new Response(JSON.stringify(TRANSCRIPT), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );
    restore = stub.restore;

    const cid = seed('server');
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        [cid]: { ...s.conversations[cid]!, title: 'Earlier conversation' },
      },
    }));
    renderShell(cid);

    await waitFor(() =>
      expect(useChatStore.getState().conversations[cid]?.title).toBe(
        'What did we decide about the ligand?',
      ),
    );
  });

  it('does not read the messages of a session this browser just warmed', async () => {
    const stub = stubFetch(
      () => new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );
    restore = stub.restore;

    renderShell(seed('local'));

    // Give the effect every chance to fire before concluding it did not.
    await waitFor(() => expect(stub.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));

    expect(transcriptReads(stub.calls)).toHaveLength(0);
    // And no banner, which is the part the chemist would actually have seen.
    expect(anyBanner()).toBeNull();
  });

  it('says so when the read fails, rather than showing an empty conversation', async () => {
    // `getMessages` swallows only `session_not_found`. A 500 used to surface as a blank transcript
    // with no way to tell "nothing was said yet" from "we could not load it".
    const stub = stubFetch((url) =>
      url.includes('/messages')
        ? new Response(JSON.stringify({ detail: 'boom' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );
    restore = stub.restore;

    renderShell(seed('server'));

    await waitFor(() => expect(anyBanner()?.kind).toBe('warn'));
    expect(anyBanner()?.action).toBe('retry');
  });
});

describe('the plan behind a rehydrated transcript', () => {
  const withPlan = (planResponse: Response) =>
    stubFetch((url) =>
      url.includes('/messages')
        ? new Response(JSON.stringify(TRANSCRIPT), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : url.includes(`/sessions/${SID}/plan`)
          ? planResponse
          : new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }),
    );

  it('restores the session’s current plan onto the newest assistant message', async () => {
    // `latestPlan` is stream-only state, so a reload used to drop the checklist while the
    // session — per GET /sessions/{id}/plan — was still proposing (and possibly blocked on) one.
    const stub = withPlan(
      new Response(
        JSON.stringify({
          plan: ['compute the pKa', 'propose a note'],
          plan_hash: 'h-restored',
          approved: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    restore = stub.restore;

    const cid = seed('server');
    renderShell(cid);
    // The strip states how much plan there is; the steps themselves are one click in. A restored
    // plan carries no `[x] `/`[ ] ` status — `GET /sessions/{id}/plan` returns bare step text —
    // so the strip counts the steps rather than claiming a position nobody reported.
    const strip = await screen.findByRole('button', { name: /plan\s+2 steps/i });
    fireEvent.click(strip);
    expect(await screen.findByText('compute the pKa')).toBeTruthy();

    const assistant = useChatStore
      .getState()
      .conversations[cid]?.messages.findLast((m) => m.role === 'assistant');
    if (assistant?.role !== 'assistant') throw new Error('no assistant message');
    expect(assistant.latestPlan).toEqual(['compute the pKa', 'propose a note']);
    expect(assistant.latestPlanHash).toBe('h-restored');
  });

  it('rehydrates without a checklist when the service has no plan route', async () => {
    // An older service 404s the plan read; a session with no plan is the ordinary case. Either
    // way the transcript still renders and no banner is raised — the checklist simply stays off.
    const stub = withPlan(new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }));
    restore = stub.restore;

    const cid = seed('server');
    renderShell(cid);
    expect(await screen.findByText('BrettPhos, at 1.2 equiv base.')).toBeTruthy();

    const assistant = useChatStore
      .getState()
      .conversations[cid]?.messages.findLast((m) => m.role === 'assistant');
    if (assistant?.role !== 'assistant') throw new Error('no assistant message');
    expect(assistant.latestPlan).toBeNull();
    expect(anyBanner()).toBeNull();
  });
});
