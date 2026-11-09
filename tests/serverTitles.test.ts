/**
 * A conversation this browser holds takes the title the service lists for it, so a rename or a
 * title the service chose after the first answer reaches every device; a title the person set
 * here is not overwritten, and one made here is titled by its first question.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { takeServerTitles } from '../src/components/Sidebar.tsx';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import type { Conversation } from '../src/state/types.ts';

const SID = 'a'.repeat(32);

function hold(over: Partial<Conversation>): string {
  const c = { ...newConversation(), sessionId: SID, sessionOrigin: 'server' as const, ...over };
  useChatStore.setState({ conversations: { [c.id]: c }, order: [c.id], activeId: null });
  return c.id;
}
const titleOf = (id: string): string | undefined =>
  useChatStore.getState().conversations[id]?.title;

beforeEach(() => useChatStore.setState({ conversations: {}, order: [], activeId: null }));

describe('titles the service lists for conversations already held', () => {
  it('replaces the title of one that came from the service, leaving its clock alone', () => {
    const id = hold({ title: 'Earlier conversation', updatedAt: 1_000 });
    takeServerTitles([{ session_id: SID, title: ' Ligand screen ' }]);
    expect(titleOf(id)).toBe('Ligand screen');
    expect(useChatStore.getState().conversations[id]?.updatedAt).toBe(1_000);
  });

  it('keeps a title the person set here', () => {
    const id = hold({ title: 'My name for it', customTitle: true });
    takeServerTitles([{ session_id: SID, title: 'Service name' }]);
    expect(titleOf(id)).toBe('My name for it');
  });

  it('keeps the title of a conversation made here, which is its first question', () => {
    const id = hold({ title: 'What is the pKa of', sessionOrigin: 'local' });
    takeServerTitles([{ session_id: SID, title: 'pKa question' }]);
    expect(titleOf(id)).toBe('What is the pKa of');
  });

  it('ignores a listing that names no title, and conversations it does not list', () => {
    const id = hold({ title: 'Kept' });
    takeServerTitles([
      { session_id: SID, title: '  ' },
      { session_id: 'b'.repeat(32), title: 'Other' },
      { session_id: SID, title: null },
    ]);
    expect(titleOf(id)).toBe('Kept');
  });
});
