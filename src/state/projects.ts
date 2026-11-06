/**
 * The person's projects and where each conversation is filed.
 *
 * `status` is the whole feature switch: until the service answers `/projects` the group-by UI and
 * every project action stay hidden (`projectsEnabled`). A conversation's placement is optimistic
 * and local first (`Conversation.projectId`), written to the service when it has a session
 * (`projectPending` until then), and put back if the service refuses, so what is shown is what
 * the service holds.
 */

import { create } from 'zustand';
import {
  fetchProjects,
  markProjectsAbsent,
  patchSession,
  projectIdOf,
  resetProjectsProbe,
  type Project,
} from '../api/projects.ts';
import type { TokenGetter } from '../api/client.ts';
import { resetWithHistory, useChatStore } from './chatStore.ts';
import type { Conversation } from './types.ts';

type Status = 'unknown' | 'ready' | 'absent' | 'failed';

interface ProjectsState {
  status: Status;
  projects: Project[];
  /** A new-project form is open; `move` files this conversation in it once created. */
  creating: { move: string | null } | null;
}

export const useProjects = create<ProjectsState>()(() => ({
  status: 'unknown',
  projects: [],
  creating: null,
}));

export const projectsEnabled = (s: Pick<ProjectsState, 'status'>): boolean => s.status === 'ready';

let loading: Promise<void> | null = null;

/** Read the list once at a time; a repeat call joins the one in flight. */
export function loadProjects(auth: TokenGetter): Promise<void> {
  loading ??= fetchProjects(auth)
    .then((result) => {
      if (result.state === 'ok')
        useProjects.setState({ status: 'ready', projects: result.projects });
      else useProjects.setState({ status: result.state });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Back to "not asked", for a sign-out or a test. */
export function resetProjects(): void {
  loading = null;
  resetProjectsProbe();
  useProjects.setState({ status: 'unknown', projects: [], creating: null });
}
resetWithHistory(resetProjects);

/**
 * The service answered, but keeps no durable record to hold projects in (a write was refused with
 * 501, or the activity snapshot said so): a folder kept only in this process's memory would be
 * gone at its next restart. The projects UI goes away and stays away until the next page load.
 */
export function markProjectsUnavailable(): void {
  loading = null;
  markProjectsAbsent();
  useProjects.setState({ status: 'absent', projects: [], creating: null });
}

/** Whether a write was refused because the service has nothing durable to write to. */
export const isNotDurable = (status: number): boolean => status === 501;

export const warn = (text: string): void =>
  useChatStore.getState().setBanner({ kind: 'warn', text });

/** The projects shown as groups, in the order the service lists them. */
export const activeProjects = (projects: readonly Project[]): Project[] =>
  projects.filter((p) => !p.archived);

/** Where the conversation on screen is filed, for a conversation made next to it. */
export function currentProjectId(): string | null {
  const { activeId, conversations } = useChatStore.getState();
  if (!projectsEnabled(useProjects.getState()) || !activeId) return null;
  const id = conversations[activeId]?.projectId ?? null;
  return id && useProjects.getState().projects.some((p) => p.id === id && !p.archived) ? id : null;
}

/** A new conversation in the project the person is working in. */
export const createInCurrentProject = (): string =>
  useChatStore.getState().createConversation(currentProjectId());

/**
 * Whether `id` names a conversation held here. Ids come from a drag payload or a stored value, so
 * the shape (the characters a minted id has, a bounded length) and ownership are checked before the
 * map is read: `conversations['__proto__']` is an object, and so is anything on its prototype.
 */
export function isKnownConversation(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(id) &&
    Object.hasOwn(useChatStore.getState().conversations, id)
  );
}

export const setPlacement = (
  conversationId: string,
  projectId: string | null,
  pending: boolean,
): void => {
  if (!isKnownConversation(conversationId)) return;
  useChatStore.setState((s) => {
    const c = s.conversations[conversationId];
    if (!c) return {};
    const { projectPending: _p, ...rest } = c;
    return {
      conversations: {
        ...s.conversations,
        [conversationId]: {
          ...rest,
          projectId,
          // A filing is an edit: the cross-tab merge keeps the newer copy.
          updatedAt: Date.now(),
          ...(pending ? { projectPending: true as const } : {}),
        },
      },
    };
  });
};

/**
 * Whether a failed write says the service will never take it: the answers that name the person,
 * the conversation, the project or the content as wrong. Everything else (no answer, a 5xx, a
 * 401 to be re-authenticated, a 408 or 429 to wait out) is worth another try.
 */
export const isRefusal = (status: number): boolean =>
  status === 403 || status === 404 || status === 409 || status === 422;

let flushing: Promise<number> | null = null;

/**
 * Write the placements chosen before a conversation had a session, now that it has one. A refused
 * placement is dropped (the service decides where a conversation is filed); one the service did not
 * answer stays pending. Resolves to how many are still waiting for a retry.
 */
export function flushPlacements(auth: TokenGetter): Promise<number> {
  flushing ??= (async () => {
    let waiting = 0;
    for (const c of Object.values(useChatStore.getState().conversations)) {
      if (!c.projectPending || !c.sessionId) continue;
      const projectId = c.projectId ?? null;
      const res = await patchSession(auth, c.sessionId, { project_id: projectId });
      const now = useChatStore.getState().conversations[c.id];
      if (!now || (now.projectId ?? null) !== projectId) continue;
      if (res.ok) setPlacement(c.id, projectId, false);
      else if (isRefusal(res.status)) setPlacement(c.id, null, false);
      else waiting += 1;
    }
    return waiting;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** The first wait before a filing the service did not answer is written again, and the longest. */
export const PLACEMENT_RETRY_START_MS = 30_000;
export const PLACEMENT_RETRY_CAP_MS = 10 * 60_000;

/**
 * The wait before retry `attempt` (0-based): double from `PLACEMENT_RETRY_START_MS`, capped at
 * `PLACEMENT_RETRY_CAP_MS`, spread by up to 20 % either way so tabs and devices that lost the
 * service together do not return together. Never past the cap.
 */
export function placementRetryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(
    PLACEMENT_RETRY_CAP_MS,
    PLACEMENT_RETRY_START_MS * 2 ** Math.min(attempt, 10),
  );
  return Math.min(PLACEMENT_RETRY_CAP_MS, base * (0.8 + random() * 0.4));
}

/**
 * Write the waiting placements now and, while the service leaves any unanswered, again after a
 * growing wait. A round that settles some filing starts the wait over. Returns the stop.
 */
export function keepFlushingPlacements(
  auth: TokenGetter,
  random: () => number = Math.random,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let before = Number.POSITIVE_INFINITY;
  const round = async (): Promise<void> => {
    const waiting = await flushPlacements(auth);
    if (stopped || waiting === 0) return;
    if (waiting < before) attempt = 0;
    before = waiting;
    timer = setTimeout(
      () => {
        attempt += 1;
        void round();
      },
      placementRetryDelay(attempt, random),
    );
  };
  void round();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** The ids with a placement waiting for a session to land on, as a primitive for a selector. */
export const pendingPlacementKey = (conversations: Record<string, Conversation>): string =>
  Object.values(conversations)
    .filter((c) => c.projectPending && c.sessionId)
    .map((c) => c.id)
    .join(',');

/**
 * Take the service's placements for conversations it lists. A choice not yet written is kept;
 * nothing is read at all unless the service speaks projects, so an older one cannot unfile.
 */
/** A listed session, with the placement the service may add to it. */
type PlacedSession = { session_id: string; project_id?: unknown };

export function applyPlacements(remote: readonly PlacedSession[]): void {
  if (!projectsEnabled(useProjects.getState())) return;
  // A summary without the field says nothing about filing (an older service), not "unfiled".
  const byId = new Map(
    remote.filter((r) => 'project_id' in r).map((r) => [r.session_id, projectIdOf(r)] as const),
  );
  useChatStore.setState((s) => {
    let changed = false;
    const conversations = { ...s.conversations };
    for (const c of Object.values(s.conversations)) {
      if (!c.sessionId || c.projectPending || !byId.has(c.sessionId)) continue;
      const next = byId.get(c.sessionId) ?? null;
      if ((c.projectId ?? null) === next) continue;
      conversations[c.id] = { ...c, projectId: next };
      changed = true;
    }
    return changed ? { conversations } : {};
  });
}
