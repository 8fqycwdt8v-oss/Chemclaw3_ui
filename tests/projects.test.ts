/**
 * Projects, read defensively: a service without them must read as "absent" (and hide the feature),
 * and a filing must be shown at once and put back when the service refuses it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROJECTS_RECHECK_MS,
  PROJECT_COLORS,
  asProjectColor,
  fetchProjects,
  projectIdOf,
  readProjects,
  resetProjectsProbe,
} from '../src/api/projects.ts';
import { fetchActivity, resetActivityProbe } from '../src/api/activity.ts';
import { forgetLocalHistory, useChatStore, newConversation } from '../src/state/chatStore.ts';
import { refreshActivity } from '../src/state/activitySync.ts';
import { useActivitySnapshot } from '../src/state/knownJobs.ts';
import type { Conversation } from '../src/state/types.ts';
import {
  applyPlacements,
  createInCurrentProject,
  isKnownConversation,
  loadProjects,
  resetProjects,
  setPlacement,
  useProjects,
} from '../src/state/projects.ts';
import {
  addProject,
  editProject,
  moveToProject,
  removeProject,
  renameConversation,
} from '../src/state/projectEdits.ts';

import {
  PLACEMENT_RETRY_CAP_MS,
  PLACEMENT_RETRY_START_MS,
  flushPlacements,
  keepFlushingPlacements,
  placementRetryDelay,
} from '../src/state/placementRetry.ts';

const auth = () => Promise.resolve(null);
const respond = (status: number, body: unknown = {}) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => {
  resetProjectsProbe();
  resetActivityProbe();
  resetProjects();
});
afterEach(() => vi.unstubAllGlobals());

describe('readProjects', () => {
  it('reads the service’s listing: id, name, colour, order, count, archived by timestamp', () => {
    const rows = [
      {
        id: 'p1',
        name: 'Suzuki',
        color: 'teal',
        position: 2,
        created_at: '2026-11-01T00:00:00Z',
        archived_at: null,
        session_count: 4,
      },
      {
        id: 'p2',
        name: 'Buchwald',
        color: 'violet',
        position: 5,
        created_at: '2026-11-01T00:00:00Z',
        archived_at: '2026-11-02T00:00:00Z',
        session_count: 0,
      },
      { id: 'p3', name: '  ' },
      { name: 'no id' },
    ];
    expect(readProjects(rows)).toEqual([
      { id: 'p1', name: 'Suzuki', color: 'teal', archived: false, position: 2, sessionCount: 4 },
      { id: 'p2', name: 'Buchwald', color: 'violet', archived: true, position: 5, sessionCount: 0 },
    ]);
  });

  it('does not read a wrapped listing: the service sends a bare array', () => {
    expect(readProjects({ projects: [{ id: 'p1', name: 'x' }] })).toBeNull();
  });

  it('is an empty list for an empty list, and null for anything that is not a listing', () => {
    expect(readProjects([])).toEqual([]);
    expect(readProjects('<html>')).toBeNull();
    expect(readProjects({ detail: 'x' })).toBeNull();
    // Rows that are some other listing (sessions) are not "no projects".
    expect(readProjects([{ session_id: 's1', title: 'x' }])).toBeNull();
  });

  it('shows another client’s colour as a palette colour, the same one every time', () => {
    expect(asProjectColor('violet')).toBe('violet');
    // The service keeps any `#rrggbb` or lower-case token: those map by a stable hash.
    expect(asProjectColor('#12ab34')).toBe(asProjectColor('#12ab34'));
    expect(PROJECT_COLORS).toContain(asProjectColor('#12ab34'));
    expect(PROJECT_COLORS).toContain(asProjectColor('chartreuse'));
    expect(asProjectColor('')).toBe('sky');
    expect(asProjectColor(undefined)).toBe('sky');
  });
});

describe('fetchProjects and fetchActivity on a stack that lacks the routes', () => {
  // The BFF answers a path outside its whitelist with a JSON 404 (`server/app.ts`).
  it.each([404, 405, 501])('read a %i as absent, and remember it', async (status) => {
    const fetchMock = respond(status, { detail: 'not found' });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchProjects(auth, 1_000)).toEqual({ state: 'absent' });
    expect(await fetchActivity(auth, { now: 1_000 })).toEqual({ state: 'absent' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await fetchProjects(auth, 2_000)).toEqual({ state: 'absent' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await fetchProjects(auth, 1_000 + PROJECTS_RECHECK_MS + 1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reads a server error as failed, not absent', async () => {
    vi.stubGlobal('fetch', respond(503, { detail: 'down' }));
    expect(await fetchProjects(auth)).toEqual({ state: 'failed' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline'))),
    );
    expect(await fetchProjects(auth)).toEqual({ state: 'failed' });
  });
});

describe('the projects switch', () => {
  it('is ready only once the service lists projects', async () => {
    vi.stubGlobal('fetch', respond(404));
    await loadProjects(auth);
    expect(useProjects.getState().status).toBe('absent');
    resetProjects();
    resetProjectsProbe();
    vi.stubGlobal('fetch', respond(200, [{ id: 'p1', name: 'Suzuki', color: 'sky' }]));
    await loadProjects(auth);
    expect(useProjects.getState()).toMatchObject({ status: 'ready' });
    expect(useProjects.getState().projects).toHaveLength(1);
  });

  it('files nothing and reads no placements while the service lacks projects', () => {
    const id = useChatStore.getState().createConversation();
    expect(useChatStore.getState().conversations[id]?.projectId).toBeUndefined();
    useChatStore.getState().setSessionId(id, 's'.repeat(32));
    applyPlacements([{ session_id: 's'.repeat(32), project_id: 'p1' }]);
    expect(useChatStore.getState().conversations[id]?.projectId).toBeUndefined();
  });
});

const ready = (): void =>
  useProjects.setState({
    status: 'ready',
    projects: [{ id: 'p1', name: 'Suzuki', color: 'sky', archived: false }],
  });

const patchConversation = (id: string, patch: Partial<Conversation>): void => {
  useChatStore.setState((s) => {
    const c = s.conversations[id];
    return c ? { conversations: { ...s.conversations, [id]: { ...c, ...patch } } } : {};
  });
};

const seedConversation = (sessionId: string | null = 's'.repeat(32)): string => {
  const c = { ...newConversation(), sessionId };
  useChatStore.setState({
    conversations: { [c.id]: c },
    order: [c.id],
    activeId: c.id,
    banners: {},
    accountBanner: null,
  });
  return c.id;
};

describe('filing a conversation', () => {
  it('shows the move at once and keeps it when the service takes it', async () => {
    ready();
    const id = seedConversation();
    const fetchMock = respond(200);
    vi.stubGlobal('fetch', fetchMock);
    const done = moveToProject(auth, id, 'p1');
    expect(useChatStore.getState().conversations[id]?.projectId).toBe('p1');
    await done;
    const conv = useChatStore.getState().conversations[id];
    expect(conv).toMatchObject({ projectId: 'p1' });
    expect(conv?.projectPending).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/sessions/${'s'.repeat(32)}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ project_id: 'p1' });
  });

  it('puts it back and says so when the service refuses', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(403));
    await moveToProject(auth, id, 'p1');
    expect(useChatStore.getState().conversations[id]?.projectId ?? null).toBeNull();
    expect(JSON.stringify(useChatStore.getState().accountBanner)).toContain('not moved');
  });

  it('keeps the move pending when the service did not answer, and writes it on the next try', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(503));
    await moveToProject(auth, id, 'p1');
    expect(useChatStore.getState().conversations[id]).toMatchObject({
      projectId: 'p1',
      projectPending: true,
    });
    expect(await flushPlacements(auth)).toBe(1);
    expect(useChatStore.getState().conversations[id]?.projectPending).toBe(true);

    vi.stubGlobal('fetch', respond(200));
    expect(await flushPlacements(auth)).toBe(0);
    expect(useChatStore.getState().conversations[id]?.projectPending).toBeUndefined();
  });

  it('drops a placement the service refuses when it is flushed', async () => {
    ready();
    const id = seedConversation(null);
    await moveToProject(auth, id, 'p1');
    useChatStore.getState().setSessionId(id, 't'.repeat(32));
    vi.stubGlobal('fetch', respond(409));
    await flushPlacements(auth);
    expect(useChatStore.getState().conversations[id]?.projectId).toBeNull();
    expect(useChatStore.getState().conversations[id]?.projectPending).toBeUndefined();
  });

  it('keeps a placement pending on an answer that asks for another try', async () => {
    ready();
    for (const status of [401, 408, 429, 500]) {
      const id = seedConversation(null);
      await moveToProject(auth, id, 'p1');
      useChatStore.getState().setSessionId(id, 't'.repeat(32));
      vi.stubGlobal('fetch', respond(status));
      expect(await flushPlacements(auth)).toBeGreaterThan(0);
      expect(useChatStore.getState().conversations[id]).toMatchObject({
        projectId: 'p1',
        projectPending: true,
      });
      useChatStore.getState().deleteConversation(id);
    }
  });

  it('ignores ids that are not conversations held here', async () => {
    ready();
    useChatStore.setState({ conversations: {}, order: [] });
    vi.stubGlobal('fetch', respond(200));
    await moveToProject(auth, '__proto__', 'p1');
    await moveToProject(auth, 'constructor', 'p1');
    expect(isKnownConversation('__proto__')).toBe(false);
    expect(isKnownConversation('toString')).toBe(false);
    // Odd shapes are refused before the map is read at all.
    expect(isKnownConversation('../x')).toBe(false);
    expect(isKnownConversation('x'.repeat(65))).toBe(false);
    expect(isKnownConversation({ id: 'a' })).toBe(false);
    expect(isKnownConversation('0123456789abcdef')).toBe(false);
    expect(Object.keys(useChatStore.getState().conversations)).toEqual([]);
  });

  it('counts a placement as an edit, for the cross-tab merge', () => {
    ready();
    const id = seedConversation();
    patchConversation(id, { updatedAt: 5 });
    setPlacement(id, 'p1', false);
    expect(useChatStore.getState().conversations[id]?.updatedAt).toBeGreaterThan(5);
  });

  it('waits for a session before writing, then writes the placement once', async () => {
    ready();
    const id = seedConversation(null);
    const fetchMock = respond(200);
    vi.stubGlobal('fetch', fetchMock);
    await moveToProject(auth, id, 'p1');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().conversations[id]).toMatchObject({
      projectId: 'p1',
      projectPending: true,
    });
    useChatStore.getState().setSessionId(id, 't'.repeat(32));
    await flushPlacements(auth);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().conversations[id]?.projectPending).toBeUndefined();
  });

  it('files a new conversation where the person is working', () => {
    ready();
    const id = seedConversation();
    patchConversation(id, { projectId: 'p1' });
    const made = createInCurrentProject();
    expect(useChatStore.getState().conversations[made]).toMatchObject({
      projectId: 'p1',
      projectPending: true,
    });
  });

  it('takes the service’s placement for a conversation, unless a choice is still unwritten', () => {
    ready();
    const id = seedConversation();
    applyPlacements([{ session_id: 's'.repeat(32), project_id: 'p1' }]);
    expect(useChatStore.getState().conversations[id]?.projectId).toBe('p1');
    // A summary without the field (an older service) says nothing about filing.
    applyPlacements([{ session_id: 's'.repeat(32) }]);
    expect(useChatStore.getState().conversations[id]?.projectId).toBe('p1');
    applyPlacements([{ session_id: 's'.repeat(32), project_id: null }]);
    expect(useChatStore.getState().conversations[id]?.projectId).toBeNull();
    patchConversation(id, { projectId: 'p1', projectPending: true });
    applyPlacements([{ session_id: 's'.repeat(32), project_id: null }]);
    expect(useChatStore.getState().conversations[id]?.projectId).toBe('p1');
  });

  it('reads the placement off a session summary', () => {
    expect(projectIdOf({ project_id: 'p1' })).toBe('p1');
    expect(projectIdOf({ project_id: 5 })).toBeNull();
    expect(projectIdOf({})).toBeNull();
  });
});

describe('writing a filing again after the service did not answer', () => {
  afterEach(() => vi.useRealTimers());
  const unanswered = async (): Promise<ReturnType<typeof vi.fn>> => {
    ready();
    const id = seedConversation();
    const fetchMock = respond(503);
    vi.stubGlobal('fetch', fetchMock);
    await moveToProject(auth, id, 'p1');
    fetchMock.mockClear();
    return fetchMock;
  };

  it('waits 30 s, then twice as long each time, to at most ten minutes, each spread by up to 20 %', () => {
    const middle = (): number => 0.5;
    const waits = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => placementRetryDelay(n, middle));
    expect(waits.slice(0, 5)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
    expect(waits.slice(5)).toEqual(Array(4).fill(PLACEMENT_RETRY_CAP_MS));
    expect(placementRetryDelay(0, () => 0)).toBeCloseTo(PLACEMENT_RETRY_START_MS * 0.8);
    expect(placementRetryDelay(0, () => 1)).toBeCloseTo(PLACEMENT_RETRY_START_MS * 1.2);
    expect(placementRetryDelay(20, () => 1)).toBe(PLACEMENT_RETRY_CAP_MS);
  });

  it('retries at growing gaps while the service stays silent, and stops when it is stopped', async () => {
    vi.useFakeTimers();
    const fetchMock = await unanswered();
    const stop = new AbortController();
    void keepFlushingPlacements(auth, stop.signal, () => 0.5);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Gaps of 30 s, 60 s, 120 s: a second try only after the first gap, a third after another two minutes.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    stop.abort();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('stops asking once the filing is written, and starts the wait over when one lands', async () => {
    vi.useFakeTimers();
    ready();
    const first = seedConversation();
    const second = { ...newConversation(), sessionId: 'u'.repeat(32) };
    useChatStore.setState((s) => ({
      conversations: { ...s.conversations, [second.id]: second },
      order: [...s.order, second.id],
    }));
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(() =>
      Promise.resolve(new Response('{}', { status: 503 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    await moveToProject(auth, first, 'p1');
    await moveToProject(auth, second.id, 'p1');
    fetchMock.mockClear();

    const stop = new AbortController();
    void keepFlushingPlacements(auth, stop.signal, () => 0.5);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // The service answers for the first conversation only: progress, so the next wait is 30 s again.
    fetchMock.mockImplementation((url) =>
      Promise.resolve(
        new Response('{}', { status: String(url).includes('s'.repeat(32)) ? 200 : 503 }),
      ),
    );
    await vi.advanceTimersByTimeAsync(120_000);
    expect(useChatStore.getState().conversations[first]?.projectPending).toBeUndefined();
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // All written: nothing more is asked.
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const settled = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchMock.mock.calls.length).toBe(settled);
    stop.abort();
  });
});

describe('editing projects', () => {
  it('creates a project from the service’s answer', async () => {
    ready();
    vi.stubGlobal('fetch', respond(201, { id: 'p9', name: 'Heck', color: 'rose' }));
    expect(await addProject(auth, ' Heck ', 'rose')).toBe('p9');
    expect(useProjects.getState().projects.map((p) => p.id)).toEqual(['p1', 'p9']);
  });

  it('does not invent a project the service did not create', async () => {
    ready();
    vi.stubGlobal('fetch', respond(500));
    expect(await addProject(auth, 'Heck', 'rose')).toBeNull();
    expect(useProjects.getState().projects).toHaveLength(1);
  });

  it('renames at once and reverts that project when the service refuses', async () => {
    ready();
    vi.stubGlobal('fetch', respond(500));
    const done = editProject(auth, 'p1', { name: 'Negishi' });
    expect(useProjects.getState().projects[0]?.name).toBe('Negishi');
    await done;
    expect(useProjects.getState().projects[0]?.name).toBe('Suzuki');
  });

  it('keeps a conversation’s own name from being replaced by its first question', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(200));
    await renameConversation(auth, id, '  Ligand screen  ');
    useChatStore.getState().appendUserMessage(id, 'a long first question about palladium');
    expect(useChatStore.getState().conversations[id]?.title).toBe('Ligand screen');
  });
});

describe('the real service’s refusals', () => {
  it('says what to do about the per-person cap (409), not that it may work later', async () => {
    ready();
    vi.stubGlobal('fetch', respond(409));
    expect(await addProject(auth, 'Heck', 'rose')).toBeNull();
    expect(JSON.stringify(useChatStore.getState().accountBanner)).toContain('as many projects');
  });

  it('asks for the listing with archived projects, which the sidebar keeps in a group', async () => {
    const fetchMock = respond(200, []);
    vi.stubGlobal('fetch', fetchMock);
    await fetchProjects(auth);
    expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toMatch(
      /\/projects\?include_archived=true$/,
    );
  });

  it('sends only the fields that changed, in the contract’s names', async () => {
    ready();
    const fetchMock = respond(200, {});
    vi.stubGlobal('fetch', fetchMock);
    await editProject(auth, 'p1', { archived: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/projects\/p1$/);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ archived: true });
  });

  it('does not take a 404 on a write for a missing route', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(404));
    await moveToProject(auth, id, 'p1');
    // Refused: put back, and the feature is still on.
    expect(useChatStore.getState().conversations[id]?.projectId ?? null).toBeNull();
    expect(useProjects.getState().status).toBe('ready');
  });

  it('deletes a project, leaving its conversations listed and unfiled', async () => {
    ready();
    const id = seedConversation();
    patchConversation(id, { projectId: 'p1' });
    const fetchMock = respond(204);
    vi.stubGlobal('fetch', fetchMock);
    await removeProject(auth, 'p1');
    expect(useProjects.getState().projects).toEqual([]);
    expect(useChatStore.getState().conversations[id]?.projectId ?? null).toBeNull();
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE');
  });

  it('brings a project back when the service will not delete it', async () => {
    ready();
    vi.stubGlobal('fetch', respond(500));
    await removeProject(auth, 'p1');
    expect(useProjects.getState().projects.map((p) => p.id)).toEqual(['p1']);
  });

  it.each([
    [403, /Only the owner/],
    [501, /keeps no conversation list/],
    [500, /did not take it/],
  ])('keeps a rename here and says why when the service answers %i', async (status, words) => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(status));
    await renameConversation(auth, id, 'Ligand screen');
    expect(useChatStore.getState().conversations[id]?.title).toBe('Ligand screen');
    expect(JSON.stringify(useChatStore.getState().accountBanner)).toMatch(words);
  });
});

describe('a service that keeps nothing durable', () => {
  it('takes a rename answered 501 as the end of projects here', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(501));
    await renameConversation(auth, id, 'Ligand screen');
    expect(useProjects.getState().status).toBe('absent');
    expect(useProjects.getState().projects).toEqual([]);
  });

  it.each([
    ['creating a project', () => addProject(auth, 'Heck', 'rose')],
    ['renaming one', () => editProject(auth, 'p1', { name: 'Negishi' })],
    ['deleting one', () => removeProject(auth, 'p1')],
  ])('takes %s answered 501 the same way', async (_what, act) => {
    ready();
    vi.stubGlobal('fetch', respond(501));
    await act();
    expect(useProjects.getState().status).toBe('absent');
  });

  it('takes filing a conversation answered 501 the same way, and puts the filing back', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(501));
    await moveToProject(auth, id, 'p1');
    expect(useProjects.getState().status).toBe('absent');
    expect(useChatStore.getState().conversations[id]?.projectId ?? null).toBeNull();
  });

  it('is not asked for its projects again after that', async () => {
    ready();
    const id = seedConversation();
    vi.stubGlobal('fetch', respond(501));
    await renameConversation(auth, id, 'Ligand screen');
    const again = respond(200, [{ id: 'p1', name: 'Suzuki', color: 'teal' }]);
    vi.stubGlobal('fetch', again);
    await loadProjects(auth);
    expect(useProjects.getState().status).toBe('absent');
    expect(again).not.toHaveBeenCalled();
  });

  it('reads an activity snapshot that says it is not durable as the same thing', async () => {
    ready();
    vi.stubGlobal('fetch', respond(200, { durable: false, sessions: [] }));
    expect(await fetchActivity(auth)).toEqual({ state: 'absent', nonDurable: true });
    await refreshActivity(auth);
    expect(useProjects.getState().status).toBe('absent');
    // And it is the board's "this browser only", never "nothing is running".
    expect(useActivitySnapshot.getState().result).toEqual({ state: 'absent', nonDurable: true });
  });

  it('reads a 501 from the activity route as absent, which is not "nothing running"', async () => {
    vi.stubGlobal('fetch', respond(501));
    expect(await fetchActivity(auth)).toEqual({ state: 'absent' });
  });
});

describe('forgetting local history', () => {
  it('also forgets the projects, the activity cursor and the folded groups', () => {
    ready();
    localStorage.setItem('chemclaw.sidebar.collapsed', '["none"]');
    localStorage.setItem('chemclaw.sidebar.collapsed.oid-1', '["project:p1"]');
    vi.spyOn(useChatStore.persist, 'clearStorage').mockImplementation(() => undefined);
    forgetLocalHistory();
    expect(useProjects.getState()).toMatchObject({ status: 'unknown', projects: [] });
    expect(localStorage.getItem('chemclaw.sidebar.collapsed')).toBeNull();
    expect(localStorage.getItem('chemclaw.sidebar.collapsed.oid-1')).toBeNull();
  });
});
