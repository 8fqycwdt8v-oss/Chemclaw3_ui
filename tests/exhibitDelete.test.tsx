/**
 * Deleting an artefact: who is offered it, the request, the confirmation, and what every store and
 * cache forgets — here and in another tab that hears the push.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../src/api/client.ts';
import { ApiError } from '../src/api/errors.ts';
import { keys, queryClient } from '../src/api/queryClient.ts';
import { DeleteExhibit, canDeleteExhibit } from '../src/components/exhibits/DeleteExhibit.tsx';
import { exhibitDeleted } from '../src/state/exhibitDeleted.ts';
import { exhibitPushed } from '../src/state/exhibitEvents.ts';
import {
  dropAllEdits,
  documentEditOf,
  setDocumentEdit,
  useExhibitEdits,
} from '../src/state/exhibitEdits.ts';
import { PANE_DEFAULT_PX, refsOf, useExhibitPane } from '../src/state/exhibitPane.ts';
import { isNote } from '../src/state/jobStreamLeader.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { frameKey } from '../src/state/userStream.ts';
import { decodeExhibitList, decodeExhibitView, type ExhibitView } from '../shared/exhibits.ts';
import { stubFetch } from './helpers.ts';
import { VIEW } from './exhibitFixtures.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const SID = 'a'.repeat(32);
const XID = VIEW.exhibit_id;
const OTHER = 'xb-9999999999999999';
const auth = async (): Promise<string | null> => null;
const view = decodeExhibitView(VIEW) as ExhibitView;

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
  queryClient.clear();
});

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

describe('who is offered Delete', () => {
  it('the conversation’s owner, or the artefact’s creator, and nobody else', () => {
    const made = { created_by: 'ana' };
    // Owner: a conversation of the reader’s own has no membership.
    expect(canDeleteExhibit(made, 'ben', false)).toBe(true);
    // A member sees it on what they made, not on what somebody else made.
    expect(canDeleteExhibit(made, 'ana', true)).toBe(true);
    expect(canDeleteExhibit(made, 'ben', true)).toBe(false);
    // Nobody is signed in: a member with no identity is offered nothing.
    expect(canDeleteExhibit(made, null, true)).toBe(false);
  });
});

describe('the delete request', () => {
  it('is a DELETE of the one artefact, with the cross-site header, and resolves on a 204', async () => {
    const stub = stubFetch(() => new Response(null, { status: 204 }));
    restore = stub.restore;
    await expect(api.deleteExhibit(SID, XID, auth)).resolves.toBeUndefined();
    expect(stub.calls[0]?.url).toBe(`/api/sessions/${SID}/exhibits/${XID}`);
    expect(stub.calls[0]?.init?.method).toBe('DELETE');
    expect(JSON.stringify(stub.calls[0]?.init?.headers)).toMatch(/x-requested-with|csrf/i);
  });

  it('says the service’s own sentence for a member who may not, and keeps the 404 for the caller', async () => {
    const stub = stubFetch((_url, _init) =>
      json(403, { detail: 'only the session’s owner or the artefact’s creator may delete it' }),
    );
    restore = stub.restore;
    const refused = await api.deleteExhibit(SID, XID, auth).catch((e: unknown) => e);
    expect((refused as ApiError).status).toBe(403);
    expect((refused as ApiError).message).toContain('owner or the artefact’s creator');
    restore();
    const gone = stubFetch(() => json(404, { detail: `no artefact '${XID}'` }));
    restore = gone.restore;
    const missing = await api.deleteExhibit(SID, XID, auth).catch((e: unknown) => e);
    expect((missing as ApiError).status).toBe(404);
  });
});

describe('what a delete forgets', () => {
  const seed = (): void => {
    useExhibitPane.getState().show(SID, XID);
    useExhibitPane.getState().addRef('c1', { exhibit_id: XID, revision: 2 });
    useExhibitPane.getState().addRef('c1', { exhibit_id: OTHER, revision: 1 });
    useExhibitPane.getState().addRef('c2', { exhibit_id: XID, revision: 1 });
    setDocumentEdit(SID, XID, { text: 'mine', base: 2, from: 'theirs', note: '' });
    queryClient.setQueryData(keys.exhibit(SID, XID, 0), view);
    queryClient.setQueryData(keys.exhibit(SID, XID, 2), view);
    queryClient.setQueryData(keys.exhibitRevisions(SID, XID), []);
    queryClient.setQueryData(keys.exhibit(SID, OTHER, 0), view);
    queryClient.setQueryData(
      keys.exhibits(SID),
      decodeExhibitList({
        enabled: true,
        exhibits: [VIEW, { ...VIEW, exhibit_id: OTHER }],
      }),
    );
    queryClient.setQueryData([...keys.myExhibits, 50], [VIEW, { ...VIEW, exhibit_id: OTHER }]);
  };

  it('drops the focus, the chips naming it, an unsaved edit of it and every cached read', () => {
    seed();
    const refetch = vi.spyOn(queryClient, 'invalidateQueries');
    exhibitDeleted(SID, XID);

    expect(useExhibitPane.getState().focus[SID]).toBeUndefined();
    expect(refsOf(useExhibitPane.getState(), 'c1').map((r) => r.exhibit_id)).toEqual([OTHER]);
    expect(refsOf(useExhibitPane.getState(), 'c2')).toEqual([]);
    expect(documentEditOf(useExhibitEdits.getState(), SID, XID)).toBeNull();
    expect(queryClient.getQueryData(keys.exhibit(SID, XID, 0))).toBeUndefined();
    expect(queryClient.getQueryData(keys.exhibit(SID, XID, 2))).toBeUndefined();
    expect(queryClient.getQueryData(keys.exhibitRevisions(SID, XID))).toBeUndefined();
    // Another artefact’s reads are untouched.
    expect(queryClient.getQueryData(keys.exhibit(SID, OTHER, 0))).toBeDefined();
    // Out of both lists at once, so the pane’s fallback cannot land on it.
    const list = queryClient.getQueryData<{ exhibits: { exhibit_id: string }[] }>(
      keys.exhibits(SID),
    );
    expect(list?.exhibits.map((x) => x.exhibit_id)).toEqual([OTHER]);
    const mine = queryClient.getQueryData<{ exhibit_id: string }[]>([...keys.myExhibits, 50]);
    expect(mine?.map((x) => x.exhibit_id)).toEqual([OTHER]);
    // And the lists are read again.
    expect(refetch).toHaveBeenCalled();
    refetch.mockRestore();
  });

  it('leaves the focus alone when another artefact was the one deleted', () => {
    seed();
    exhibitDeleted(SID, OTHER);
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(XID);
  });

  it('is what another tab does when the push says an artefact was deleted', async () => {
    seed();
    exhibitPushed(SID, XID);
    // The cleanup is a chunk of its own, so it lands a moment after the push.
    await waitFor(() => expect(useExhibitPane.getState().focus[SID]).toBeUndefined());
    expect(queryClient.getQueryData(keys.exhibit(SID, XID, 0))).toBeUndefined();
  });

  it('is a plain refetch when the push names nothing deleted', () => {
    seed();
    exhibitPushed(SID);
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(XID);
    expect(queryClient.getQueryData(keys.exhibit(SID, OTHER, 0))).toBeDefined();
  });
});

describe('the push of a delete between tabs', () => {
  it('is not taken for the write it removes: the key carries the op', () => {
    const base = { type: 'exhibit', exhibit_id: XID, kind: 'table', revision: 3 } as const;
    expect(frameKey({ ...base, op: 'revised' } as never)).not.toBe(
      frameKey({ ...base, op: 'deleted' } as never),
    );
  });

  it('is relayed with the artefact it removed, and the relay refuses a malformed one', () => {
    expect(isNote({ kind: 'exhibit', sessionId: SID, deleted: XID })).toBe(true);
    expect(isNote({ kind: 'exhibit', sessionId: SID })).toBe(true);
    expect(isNote({ kind: 'exhibit', sessionId: SID, deleted: 7 })).toBe(false);
  });

  it('is no card in an answer, where a creation is', () => {
    useChatStore.setState({ conversations: {}, order: [], activeId: null, jobFeed: [] });
    const cid = useChatStore.getState().createConversation();
    const mid = useChatStore.getState().startAssistantMessage(cid);
    const rows = (): number => {
      const message = useChatStore
        .getState()
        .conversations[cid]?.messages.find((m) => m.id === mid);
      return message?.role === 'assistant' ? message.trace.length : -1;
    };
    useChatStore.getState().applyEvent(cid, mid, { ...exhibitEvent(), op: 'deleted' });
    expect(rows()).toBe(0);
    useChatStore.getState().applyEvent(cid, mid, exhibitEvent());
    expect(rows()).toBe(1);
  });
});

function exhibitEvent() {
  return {
    type: 'exhibit',
    exhibit_id: XID,
    revision: 1,
    kind: 'table',
    title: 'Solvent ranking',
    op: 'created',
    author_kind: 'agent',
    author: 'chemclaw',
  } as const;
}

describe('the confirmation', () => {
  const mount = (onProblem = vi.fn()) => {
    const onOpenChange = vi.fn();
    render(
      <DeleteExhibit
        sessionId={SID}
        view={view}
        revisionCount={2}
        open
        onOpenChange={onOpenChange}
        onProblem={onProblem}
      />,
    );
    return { onProblem, onOpenChange };
  };

  it('says what goes before anything is sent, and asks for the destructive action by name', () => {
    const stub = stubFetch(() => new Response(null, { status: 204 }));
    restore = stub.restore;
    mount();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Delete “Solvent ranking”?');
    expect(dialog.textContent).toContain('all 2 of its revisions');
    expect(dialog.textContent).toContain('cannot be undone');
    expect(stub.calls).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Keep it' })).toBeTruthy();
  });

  it('deletes on confirmation and forgets the artefact', async () => {
    const stub = stubFetch(() => new Response(null, { status: 204 }));
    restore = stub.restore;
    useExhibitPane.getState().show(SID, XID);
    const { onProblem } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Delete artefact' }));
    await waitFor(() => expect(useExhibitPane.getState().focus[SID]).toBeUndefined());
    expect(stub.calls[0]?.init?.method).toBe('DELETE');
    expect(onProblem).toHaveBeenCalledWith(null);
  });

  it('treats an artefact that is already gone as deleted', async () => {
    const stub = stubFetch(() => json(404, { detail: 'no artefact' }));
    restore = stub.restore;
    useExhibitPane.getState().show(SID, XID);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Delete artefact' }));
    await waitFor(() => expect(useExhibitPane.getState().focus[SID]).toBeUndefined());
  });

  it('keeps everything and says why when the service refuses', async () => {
    const stub = stubFetch(() =>
      json(403, { detail: 'only the session’s owner or the artefact’s creator may delete it' }),
    );
    restore = stub.restore;
    useExhibitPane.getState().show(SID, XID);
    const { onProblem } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Delete artefact' }));
    await waitFor(() =>
      expect(onProblem).toHaveBeenCalledWith(expect.stringContaining('may delete it')),
    );
    expect(useExhibitPane.getState().focus[SID]?.exhibitId).toBe(XID);
  });
});
