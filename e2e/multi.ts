/**
 * Helpers for specs that run several conversations at once against the scripted fixture
 * (`e2e/fixture-multi.ts`). The fixture is reached directly, not through the BFF, which never
 * proxies `/__fixture/*`.
 */

import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ScriptBody } from './fixture-multi.ts';

/** `playwright.config.ts`'s `FIXTURE_PORT`. */
export const FIXTURE = 'http://127.0.0.1:4322';

/** The key the dev-auth build stores history under. */
export const STORAGE_KEY = 'chemclaw3.chat.v2.dev-user';

/** A fresh session id in the service's shape, unique per call so parallel specs never share one. */
export const newSessionId = (): string => randomUUID().replaceAll('-', '');

export async function script(request: APIRequestContext, body: ScriptBody): Promise<void> {
  const res = await request.post(`${FIXTURE}/__fixture/script`, { data: body });
  if (!res.ok()) throw new Error(`fixture script refused: ${res.status()}`);
}

export async function switchBackend(
  request: APIRequestContext,
  stubs: Partial<Record<'activity' | 'userEvents' | 'projects' | 'rename', boolean>>,
): Promise<void> {
  await request.post(`${FIXTURE}/__fixture/backend`, { data: stubs });
}

export interface FixtureState {
  scripts: {
    sessionId: string;
    group: string | null;
    used: number;
    running: boolean;
    stops: { immediate: number; deferred: number };
    transcript: number;
  }[];
  groups: { name: string; limit: number; active: string[] }[];
}

export async function fixtureState(request: APIRequestContext): Promise<FixtureState> {
  return (await request.get(`${FIXTURE}/__fixture/state`)).json() as Promise<FixtureState>;
}

export interface SeedConversation {
  id: string;
  sessionId: string;
  title: string;
  /** Extra persisted fields, e.g. an interrupted assistant message. */
  messages?: unknown[];
}

/** Seed persisted conversations (newest first) before the page loads. */
export async function seedConversations(
  page: Page,
  conversations: SeedConversation[],
  activeId: string = conversations[0]?.id ?? '',
): Promise<void> {
  const now = Date.now();
  const state = {
    version: 4,
    state: {
      conversations: Object.fromEntries(
        conversations.map((c, i) => [
          c.id,
          {
            id: c.id,
            sessionId: c.sessionId,
            title: c.title,
            createdAt: now - 1_000 * (i + 1),
            updatedAt: now - 1_000 * (i + 1),
            lastViewedAt: now,
            lastActivityAt: now - 1_000 * (i + 1),
            messages: c.messages ?? [],
            contextLost: false,
            sessionOrigin: 'local',
          },
        ]),
      ),
      order: conversations.map((c) => c.id),
      activeId,
      drafts: {},
      jobFeed: [],
      digests: [],
      checkIns: [],
      notifyOnJobComplete: false,
    },
  };
  await page.addInitScript(
    ([key, value]) => {
      // Only the first load of the test: a reload must see what the app wrote since.
      if (!window.sessionStorage.getItem('seeded')) {
        window.localStorage.setItem(key as string, value as string);
        window.sessionStorage.setItem('seeded', '1');
      }
    },
    [STORAGE_KEY, JSON.stringify(state)],
  );
}
