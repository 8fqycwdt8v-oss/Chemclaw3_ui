/**
 * Writing projects: create, rename, recolour, archive, delete. Split from the reads in
 * `projects.ts` so the code that only the project menus use is fetched with them.
 */

import type { ProjectIn, ProjectPatchIn } from '../../shared/wire.ts';
import type { TokenGetter } from './client.ts';
import {
  readProjects,
  request,
  type Project,
  type ProjectColor,
  type WriteResult,
} from './projects.ts';

/**
 * A created project is whatever the service answers with (201); `null` when it answers with
 * nothing readable. A 409 is the per-person cap.
 */
export async function createProject(
  auth: TokenGetter,
  input: { name: string; color: ProjectColor },
): Promise<WriteResult<Project | null>> {
  try {
    const body = { name: input.name, color: input.color } satisfies ProjectIn;
    const res = await request(auth, 'POST', '/projects', body);
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, value: readProjects([await res.json().catch(() => null)])?.[0] ?? null };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Rename, recolour, reorder, or archive (`archived: true`) or restore a project. */
export async function updateProject(
  auth: TokenGetter,
  id: string,
  patch: { name?: string; color?: ProjectColor; position?: number; archived?: boolean },
): Promise<WriteResult<null>> {
  try {
    const body = patch satisfies ProjectPatchIn;
    const res = await request(auth, 'PATCH', `/projects/${encodeURIComponent(id)}`, body);
    return res.ok ? { ok: true, value: null } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** Delete a project; its conversations are unplaced, never deleted. */
export async function deleteProject(auth: TokenGetter, id: string): Promise<WriteResult<null>> {
  try {
    const res = await request(auth, 'DELETE', `/projects/${encodeURIComponent(id)}`);
    return res.ok ? { ok: true, value: null } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
