/**
 * A question the turn cap holds is on screen: at the end of the transcript, as what it will be, with
 * a way to take it back. It was only a line of status under the composer, so the person could not
 * see what they had asked, and a reload looked like it had eaten it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Composer } from '../src/components/Composer.tsx';
import { MessageList } from '../src/components/MessageList.tsx';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';
import type { LiveTurn } from '../src/state/types.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({ auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true }),
}));

const ID = 'conv-held';
const WORDS = 'What is the pKa of 2-MeTHF?\nAnd its flash point?';

const turn = (id: string): LiveTurn => ({
  conversationId: id,
  messageId: 'm',
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt: 0,
});

function hold(): void {
  useChatStore.setState({
    conversations: {
      [ID]: {
        ...newConversation(),
        id: ID,
        title: 'Held',
        messages: [{ id: 'u1', role: 'user', text: 'An earlier question', at: 1 }],
      },
    },
    order: [ID],
    activeId: ID,
    screenId: ID,
    drafts: {},
    // Four other answers hold every slot.
    turns: Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, turn(k)])),
    heldSends: { [ID]: { text: WORDS, since: 1, retryAt: null, attempts: 0 } },
    jobFeed: [],
  });
}

let restore: (() => void) | null = null;

beforeEach(() => {
  cleanup();
  restore = stubFetch(
    () => new Response('[]', { headers: { 'content-type': 'application/json' } }),
  ).restore;
  hold();
});
afterEach(() => {
  cleanup();
  restore?.();
  setNavigator(null);
});

describe('a held message', () => {
  it('shows as a pending bubble at the end of the transcript, with a way to cancel', () => {
    render(<MessageList conversationId={ID} />);
    const bubble = screen.getByRole('group', { name: 'Message waiting to be sent' });
    expect(bubble.textContent).toContain('What is the pKa of 2-MeTHF?');
    expect(bubble.textContent).toContain('Waiting for a free slot');
    // Not a sent message: nothing to edit or resend, and it cannot be selected as one.
    expect(bubble.querySelector('.select-none')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: 'Edit and resend' })).toHaveLength(1);
    // And it is after the earlier question, not among the stored messages.
    const text = document.body.textContent ?? '';
    expect(text.indexOf('An earlier question')).toBeLessThan(text.indexOf('What is the pKa'));
    expect(useChatStore.getState().conversations[ID]?.messages).toHaveLength(1);
  });

  it('goes back into the box when cancelled, and the bubble goes', () => {
    render(<MessageList conversationId={ID} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this waiting message' }));
    expect(screen.queryByRole('group', { name: 'Message waiting to be sent' })).toBeNull();
    expect(useChatStore.getState().heldSends).toEqual({});
    expect(useChatStore.getState().drafts[ID]).toBe(WORDS);
  });

  it('comes back as the draft after a reload, never as a sent message', () => {
    const persist = useChatStore.persist.getOptions().partialize;
    const saved = persist?.(useChatStore.getState()) as {
      drafts: Record<string, string>;
      conversations: Record<string, { messages: { text?: string }[] }>;
    };
    expect(saved.drafts[ID]).toBe(WORDS);
    expect(saved.conversations[ID]?.messages.map((m) => m.text)).toEqual(['An earlier question']);
  });

  it('keeps what the person typed after sending, under the held words, rather than losing one', () => {
    useChatStore.setState({ drafts: { [ID]: 'a follow-up' } });
    const saved = useChatStore.persist.getOptions().partialize?.(useChatStore.getState()) as {
      drafts: Record<string, string>;
    };
    expect(saved.drafts[ID]).toBe(`${WORDS}\n\na follow-up`);
    // The same words twice are not doubled.
    useChatStore.setState({ drafts: { [ID]: WORDS } });
    const again = useChatStore.persist.getOptions().partialize?.(useChatStore.getState()) as {
      drafts: Record<string, string>;
    };
    expect(again.drafts[ID]).toBe(WORDS);
  });
});

describe('the capacity meter', () => {
  it('says how many answers hold the slots and opens the board', () => {
    const opened: string[] = [];
    setNavigator((to) => void opened.push(to));
    render(<Composer conversationId={ID} />);
    const meter = screen.getByRole('button', {
      name: /4 of 4 answers running\. Open the activity board/,
    });
    expect(meter.textContent).toBe('4 of 4 answers');
    fireEvent.click(meter);
    expect(opened).toEqual(['/activity']);
  });

  it('is there with two answers running, and not with fewer', () => {
    useChatStore.setState({ heldSends: {}, turns: { a: turn('a') } });
    const { rerender } = render(<Composer conversationId={ID} />);
    expect(screen.queryByText(/of 4 answers/)).toBeNull();
    useChatStore.setState({ turns: { a: turn('a'), b: turn('b') } });
    rerender(<Composer conversationId={ID} />);
    expect(screen.getByText('2 of 4 answers')).toBeTruthy();
  });

  it('lets the banner wrap instead of cutting the sentence off', () => {
    render(<Composer conversationId={ID} />);
    const banner = screen.getByText(/Your message goes out when one finishes/);
    expect(banner.className).not.toContain('truncate');
  });
});
