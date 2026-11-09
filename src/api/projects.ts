/**
 * Projects (a person's own folders for conversations), read and written against the contract's
 * `ProjectOut` / `ProjectIn` / `ProjectPatchIn` / `SessionPatchIn`.
 *
 * A service without `/projects` (404, 405, 501 on the listing) is not an error: the first read
 * answers `absent`, the answer is remembered, and the projects UI stays hidden, because folders
 * kept only in this browser would be a lie when they are meant to follow the person to another
 * device. A 404 on a write or on `GET /sessions?project=` is not that: it names a project that is
 * not this person's, and never marks the route absent.
 */

import { config } from '../env.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';
import type { ProjectOut, SessionPatchIn } from '../../shared/wire.ts';
import { ABSENT_STATUSES } from './activity.ts';
import { tokenFrom, type TokenGetter } from './client.ts';

export interface Project {
  id: string;
  name: string;
  /** The palette token this project shows: its own when it is one of `PROJECT_COLORS`. */
  color: ProjectColor;
  archived: boolean;
  /** Where the service orders it; the list arrives in this order. Absent on a project made here. */
  position?: number;
  /** Conversations filed in it, as the service counts them. Absent on a project made here. */
  sessionCount?: number;
}

/** The six colours a project may carry; each is a token pair in `index.css`. */
export const PROJECT_COLORS = ['sky', 'teal', 'amber', 'rose', 'violet', 'slate'] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

/**
 * The token a stored colour shows as. The service keeps any `#rrggbb` or lower-case token of up to
 * 32 characters, so another client's colour is mapped onto the palette by a stable hash rather than
 * all reading as the first.
 */
export const asProjectColor = (value: unknown): ProjectColor => {
  const known = PROJECT_COLORS.find((name) => name === value);
  if (known) return known;
  if (typeof value !== 'string' || value === '') return PROJECT_COLORS[0];
  let hash = 0;
  for (const ch of value) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[hash % PROJECT_COLORS.length] ?? PROJECT_COLORS[0];
};

/** `absent`: no such route (404, 405, 501). `failed`: the route exists and errored. */
export type ProjectsResult =
  { state: 'ok'; projects: Project[] } | { state: 'absent' } | { state: 'failed' };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Read a listing (a JSON array of `ProjectOut`). `null` when the body is not one, so a proxy's HTML
 * page, or a listing of something else, is not "no projects".
 */
export function readProjects(raw: unknown): Project[] | null {
  if (!Array.isArray(raw)) return null;
  const projects: Project[] = [];
  for (const row of raw as unknown[]) {
    if (typeof row !== 'object' || row === null) continue;
    const r = row as Partial<ProjectOut>;
    const id = str(r.id);
    const name = str(r.name).trim();
    if (!id || !name) continue;
    projects.push({
      id,
      name,
      color: asProjectColor(r.color),
      archived: typeof r.archived_at === 'string' && r.archived_at !== '',
      position: typeof r.position === 'number' ? r.position : 0,
      sessionCount: typeof r.session_count === 'number' ? r.session_count : 0,
    });
  }
  // Rows that are all unreadable are some other listing (or a newer shape), not "no projects".
  return projects.length === 0 && raw.length > 0 ? null : projects;
}

/** How long a missing route is remembered, so a service without it is not asked on every mount. */
export const PROJECTS_RECHECK_MS = 5 * 60 * 1000;

let absentUntil = 0;

/** Forget that the route was missing (a sign-out, a test). */
export function resetProjectsProbe(): void {
  absentUntil = 0;
}

/** Remember that projects cannot be kept here, so the listing is not asked again for a while. */
export function markProjectsAbsent(now: number = Date.now()): void {
  absentUntil = now + PROJECTS_RECHECK_MS;
}

export async function request(
  auth: TokenGetter,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<Response> {
  const token = await tokenFrom(auth);
  return fetch(`${config.apiBase}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      [CSRF_HEADER]: CSRF_VALUE,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Ask for the person's projects. Never throws. */
export async function fetchProjects(
  auth: TokenGetter,
  now: number = Date.now(),
): Promise<ProjectsResult> {
  if (now < absentUntil) return { state: 'absent' };
  try {
    // Archived ones too: the sidebar keeps them in a group of their own.
    const res = await request(auth, 'GET', '/projects?include_archived=true');
    if (ABSENT_STATUSES.has(res.status)) {
      absentUntil = now + PROJECTS_RECHECK_MS;
      return { state: 'absent' };
    }
    if (!res.ok) return { state: 'failed' };
    const projects = readProjects(await res.json());
    if (!projects) {
      absentUntil = now + PROJECTS_RECHECK_MS;
      return { state: 'absent' };
    }
    absentUntil = 0;
    return { state: 'ok', projects };
  } catch {
    return { state: 'failed' };
  }
}

/** A write's outcome. */
export type WriteResult<T> = { ok: true; value: T } | { ok: false; status: number };

/**
 * Change a session's own fields: its title (owner only: a member gets 403, a service without the
 * durable store 501) or this person's placement (`project_id`, `null` to unfile), which is per
 * person so a member can file a shared conversation. A 404 is an unknown conversation or a project
 * that is not this person's.
 */
export async function patchSession(
  auth: TokenGetter,
  sessionId: string,
  patch: SessionPatchIn,
): Promise<WriteResult<null>> {
  try {
    const res = await request(auth, 'PATCH', `/sessions/${encodeURIComponent(sessionId)}`, patch);
    return res.ok ? { ok: true, value: null } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** The placement a session summary carries, when the service sends one. */
export function projectIdOf(summary: object): string | null {
  const id = (summary as { project_id?: unknown }).project_id;
  return typeof id === 'string' && id ? id : null;
}
