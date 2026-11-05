/**
 * Writing projects: create, rename, recolour, archive. Split from the reads in `projects.ts` so
 * the code that only the project menus use is fetched with them.
 */

import type { TokenGetter } from './client.ts';
import {
  readProjects,
  request,
  type Project,
  type ProjectColor,
  type WriteResult,
} from './projects.ts';

/** A created project is whatever the service answers with; `null` when it answers with none. */
export async function createProject(
  auth: TokenGetter,
  input: { name: string; color: ProjectColor },
): Promise<WriteResult<Project | null>> {
  try {
    const res = await request(auth, 'POST', '/projects', input);
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, value: readProjects([await res.json().catch(() => null)])?.[0] ?? null };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Rename, recolour or archive (`archived: true`) or restore a project. */
export async function updateProject(
  auth: TokenGetter,
  id: string,
  patch: { name?: string; color?: ProjectColor; archived?: boolean },
): Promise<WriteResult<null>> {
  try {
    const res = await request(auth, 'PATCH', `/projects/${encodeURIComponent(id)}`, patch);
    return res.ok ? { ok: true, value: null } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
