/**
 * Changing projects and conversations from the sidebar's menus: create, rename, recolour, archive,
 * move, rename a conversation. Each shows its effect at once and puts it back if the service
 * refuses. Loaded with the menus that call it, not with the first paint.
 */

import { createProject, deleteProject, updateProject } from '../api/projectWrites.ts';
import { patchSession, type Project, type ProjectColor } from '../api/projects.ts';
import type { TokenGetter } from '../api/client.ts';
import { useChatStore } from './chatStore.ts';
import {
  isKnownConversation,
  isNotDurable,
  isRefusal,
  markProjectsUnavailable,
  projectsEnabled,
  setPlacement,
  useProjects,
  warn,
} from './projects.ts';

/**
 * File a new project; resolves to its id, or `null` after saying why not. Not optimistic: an id
 * that does not exist on the service cannot hold a conversation.
 */
export async function addProject(
  auth: TokenGetter,
  name: string,
  color: ProjectColor,
): Promise<string | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const res = await createProject(auth, { name: trimmed, color });
  if (!res.ok && isNotDurable(res.status)) {
    markProjectsUnavailable();
    return null;
  }
  if (!res.ok || !res.value) {
    // 409 is the per-person cap: waiting will not help, so the sentence says what will.
    warn(
      !res.ok && res.status === 409
        ? 'You already have as many projects as the service allows. Delete one you no longer use.'
        : `The project “${trimmed}” was not created. Try again in a moment.`,
    );
    return null;
  }
  useProjects.setState((s) => ({ projects: [...s.projects, res.value as Project] }));
  return res.value.id;
}

/** Rename, recolour, archive or restore, shown at once and put back if the service refuses. */
export async function editProject(
  auth: TokenGetter,
  id: string,
  patch: { name?: string; color?: ProjectColor; position?: number; archived?: boolean },
): Promise<void> {
  const before = useProjects.getState().projects;
  const apply = (list: readonly Project[]): Project[] =>
    list.map((p) => (p.id === id ? { ...p, ...patch } : p));
  useProjects.setState({ projects: apply(before) });
  const res = await updateProject(auth, id, patch);
  if (!res.ok && isNotDurable(res.status)) {
    markProjectsUnavailable();
    return;
  }
  if (!res.ok) {
    // Only this project's fields go back: another edit may have landed in the meantime.
    const prior = before.find((p) => p.id === id);
    if (prior)
      useProjects.setState((s) => ({ projects: s.projects.map((p) => (p.id === id ? prior : p)) }));
    warn('The project was not changed. Try again in a moment.');
  }
}

/**
 * Delete a project. Its conversations are unplaced, not deleted: they stay listed, under "No
 * project". Shown at once, and put back if the service refuses.
 */
export async function removeProject(auth: TokenGetter, id: string): Promise<void> {
  const before = useProjects.getState().projects;
  useProjects.setState({ projects: before.filter((p) => p.id !== id) });
  const res = await deleteProject(auth, id);
  if (!res.ok && isNotDurable(res.status)) {
    markProjectsUnavailable();
    return;
  }
  // A 404 says it is already gone, which is what was asked for.
  if (res.ok || res.status === 404) {
    useChatStore.setState((s) => {
      const filed = Object.values(s.conversations).filter((c) => c.projectId === id);
      if (filed.length === 0) return {};
      const conversations = { ...s.conversations };
      for (const c of filed) conversations[c.id] = { ...c, projectId: null };
      return { conversations };
    });
    return;
  }
  useProjects.setState((s) => (s.projects.some((p) => p.id === id) ? {} : { projects: before }));
  warn('The project was not deleted. Try again in a moment.');
}

/**
 * File a conversation in a project (`null`: no project). Shown at once. A conversation with no
 * session yet is written when it gets one (`placementRetry.ts`).
 */
export async function moveToProject(
  auth: TokenGetter,
  conversationId: string,
  projectId: string | null,
): Promise<void> {
  if (!isKnownConversation(conversationId)) return;
  const conv = useChatStore.getState().conversations[conversationId];
  if (!conv || (conv.projectId ?? null) === projectId) return;
  const previous = conv.projectId ?? null;
  const previousPending = conv.projectPending === true;
  setPlacement(conversationId, projectId, true);
  if (!conv.sessionId) return;
  const res = await patchSession(auth, conv.sessionId, { project_id: projectId });
  const now = useChatStore.getState().conversations[conversationId];
  // Superseded by a later move: that one owns the outcome.
  if (!now || (now.projectId ?? null) !== projectId) return;
  if (!res.ok && isNotDurable(res.status)) {
    setPlacement(conversationId, previous, previousPending);
    markProjectsUnavailable();
    return;
  }
  if (res.ok) setPlacement(conversationId, projectId, false);
  else if (isRefusal(res.status)) {
    setPlacement(conversationId, previous, previousPending);
    warn('The conversation was not moved. Try again in a moment.');
  }
  // Otherwise the service did not answer: the move stays shown and pending, and is retried.
}

/** Rename a conversation here, and on the service when it has one (the owner's right). */
export async function renameConversation(
  auth: TokenGetter,
  conversationId: string,
  title: string,
): Promise<void> {
  const trimmed = title.trim();
  const conv = useChatStore.getState().conversations[conversationId];
  if (!conv || !trimmed || trimmed === conv.title) return;
  useChatStore.setState((s) => {
    const c = s.conversations[conversationId];
    return c
      ? {
          conversations: {
            ...s.conversations,
            [conversationId]: {
              ...c,
              title: trimmed,
              customTitle: true as const,
              updatedAt: Date.now(),
            },
          },
        }
      : {};
  });
  if (!conv.sessionId || conv.membership || !projectsEnabled(useProjects.getState())) return;
  const res = await patchSession(auth, conv.sessionId, { title: trimmed });
  if (res.ok) return;
  // A service that keeps no durable record has no folders either: they would vanish with it.
  if (isNotDurable(res.status)) markProjectsUnavailable();
  warn(
    res.status === 403
      ? 'Only the owner can rename a shared conversation. The new name is kept in this browser only.'
      : res.status === 501
        ? 'This service keeps no conversation list, so the new name is kept in this browser only.'
        : 'The new name is kept in this browser only: the service did not take it.',
  );
}
