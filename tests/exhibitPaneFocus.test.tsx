/**
 * What the pane shows when something else moves: an artefact asked for before the list holds it, an
 * agent's new artefact while the chemist is editing another, and a listed calculation file that
 * cannot be downloaded.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { PaneBody } from '../src/components/exhibits/ExhibitPane.tsx';
import { CalcArtifactsResult } from '../src/results/CalcArtifacts.tsx';
import { exhibitArrived } from '../src/state/exhibitEvents.ts';
import { PANE_DEFAULT_PX, useExhibitPane } from '../src/state/exhibitPane.ts';
import { dropAllEdits, setDocumentEdit } from '../src/state/exhibitEdits.ts';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { decodeExhibitList } from '../shared/exhibits.ts';
import { keys, queryClient } from '../src/api/queryClient.ts';
import { stubFetch } from './helpers.ts';
import { VIEW } from './exhibitFixtures.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const SID = 'a'.repeat(32);
const XID = VIEW.exhibit_id;
const NEW = 'xb-9999999999999999';
const CONVERSATION = 'c-focus';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let restore: (() => void) | null = null;

beforeEach(() => {
  useExhibitPane.setState({
    open: true,
    sheetOpen: false,
    tab: 'artefacts',
    focus: {},
    dismissedThisTurn: {},
    widthPx: PANE_DEFAULT_PX,
    refs: {},
    focusRequested: false,
  });
  dropAllEdits();
  useChatStore.setState({
    conversations: { [CONVERSATION]: { ...newConversation(), id: CONVERSATION, sessionId: SID } },
    order: [CONVERSATION],
    activeId: CONVERSATION,
  });
});

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

describe('an artefact asked for before the list holds it', () => {
  it('stays the one asked for, and the list is read again, instead of an older one taking over', async () => {
    const stub = stubFetch((url) =>
      url.includes(`/exhibits/${XID}`) ? json(200, VIEW) : json(404, { detail: 'not found' }),
    );
    restore = stub.restore;
    const invalidated = vi.spyOn(queryClient, 'invalidateQueries');
    // A pin just made this one; the list in hand predates it.
    useExhibitPane.getState().show(SID, NEW);
    const { exhibits } = decodeExhibitList({ enabled: true, exhibits: [VIEW] });
    render(<PaneBody conversationId={CONVERSATION} sessionId={SID} exhibits={exhibits} />);
    await waitFor(() =>
      expect(
        invalidated.mock.calls.some(
          ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(keys.exhibits(SID)),
        ),
      ).toBe(true),
    );
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(NEW);
    invalidated.mockRestore();
  });

  it('still pins the first artefact when nothing at all was chosen', async () => {
    const stub = stubFetch((url) =>
      url.includes(`/exhibits/${XID}`) ? json(200, VIEW) : json(404, { detail: 'not found' }),
    );
    restore = stub.restore;
    const { exhibits } = decodeExhibitList({ enabled: true, exhibits: [VIEW] });
    render(<PaneBody conversationId={CONVERSATION} sessionId={SID} exhibits={exhibits} />);
    await waitFor(() => expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(XID));
  });
});

describe('an agent’s new artefact while the chemist edits another', () => {
  it('does not take the pane away from the unsaved edit', () => {
    useExhibitPane.getState().focusOnly(SID, XID);
    setDocumentEdit(SID, XID, { text: 'mine', base: 2, from: 'theirs', note: '' });
    useExhibitPane.getState().turnStarted(CONVERSATION);
    exhibitArrived(SID, {
      type: 'exhibit',
      exhibit_id: NEW,
      revision: 1,
      kind: 'table',
      title: 'New table',
      op: 'created',
      author_kind: 'agent',
      author: 'chemclaw',
    });
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(XID);
  });

  it('opens on it as before when nothing is being edited', () => {
    useExhibitPane.getState().focusOnly(SID, XID);
    useExhibitPane.getState().turnStarted(CONVERSATION);
    exhibitArrived(SID, {
      type: 'exhibit',
      exhibit_id: NEW,
      revision: 1,
      kind: 'table',
      title: 'New table',
      op: 'created',
      author_kind: 'agent',
      author: 'chemclaw',
    });
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(NEW);
  });
});

describe('a listed calculation file', () => {
  it('offers no download for a ref the BFF would refuse, and says why', () => {
    render(
      <CalcArtifactsResult
        data={{
          items: [
            { artifact_ref: 'k@1:a:b#xtbopt.xyz', name: 'xtbopt.xyz', byte_size: 10 },
            { artifact_ref: 'k@1:a:b#bad name', name: 'bad name', byte_size: 10 },
          ],
        }}
        compact={false}
        tool="list_artifacts"
        onUsed={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Download xtbopt.xyz' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download bad name' })).toBeNull();
    expect(screen.getByText('no download: not a stored file name')).toBeTruthy();
  });
});
