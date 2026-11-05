/**
 * Helpers for specs that run several conversations at once against the scripted fixture
 * (`e2e/fixture-multi.ts`). The fixture is reached directly, not through the BFF, which never
 * proxies `/__fixture/*`.
 */

import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page, type Route } from '@playwright/test';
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
  projects: { id: string; name: string; color: string; archived: boolean }[];
  placements: Record<string, string | null>;
  titles: Record<string, string>;
  scripts: {
    sessionId: string;
    group: string | null;
    used: number;
    running: boolean;
    stops: { immediate: number; deferred: number; reattached: number };
    transcript: number;
  }[];
  groups: { name: string; limit: number; active: string[] }[];
}

export async function fixtureState(request: APIRequestContext): Promise<FixtureState> {
  return (await request.get(`${FIXTURE}/__fixture/state`)).json() as Promise<FixtureState>;
}

/**
 * Answer the routes the service may gain from the fixture's stubs. The BFF forwards only what its
 * whitelist names, so a browser run reaches `/projects` and `PATCH /sessions/{id}` through the page
 * instead; without this the UI sees the 404 a stack without them gives, which is the default.
 */
export async function routeNewBackend(page: Page, request: APIRequestContext): Promise<void> {
  const forward = async (route: Route): Promise<void> => {
    const req = route.request();
    const url = new URL(req.url());
    const res = await request.fetch(
      `${FIXTURE}${url.pathname.replace(/^\/api/, '')}${url.search}`,
      {
        method: req.method(),
        headers: { 'content-type': 'application/json' },
        ...(req.postData() ? { data: req.postData() as string } : {}),
      },
    );
    await route.fulfill({ response: res });
  };
  await page.route(/\/api\/(projects(\/[^/?]+)?|activity)(\?.*)?$/, forward);
  await page.route(/\/api\/sessions\/[0-9a-f]{32}$/, (route) =>
    route.request().method() === 'PATCH' ? forward(route) : route.fallback(),
  );
}

/** Open the conversation list: it is a drawer below `lg`. */
export async function openSidebar(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) await page.getByRole('button', { name: 'Conversations' }).click();
}

export interface SeedConversation {
  id: string;
  sessionId: string;
  title: string;
  /** A project the person already filed it in. */
  projectId?: string;
  /** Mark it as last viewed this long ago (ms), so an answer that ended since is news. */
  viewedAgoMs?: number;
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
            lastViewedAt: now - (c.viewedAgoMs ?? 0),
            lastActivityAt: now - 1_000 * (i + 1),
            messages: c.messages ?? [],
            contextLost: false,
            sessionOrigin: 'local',
            ...(c.projectId ? { projectId: c.projectId } : {}),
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

/**
 * Open a conversation from the sidebar, the way a person does, so no page load interrupts the turns
 * running in the others. Below `lg` the list lives in a drawer.
 */
export async function openConversation(
  page: Page,
  isMobile: boolean,
  title: string,
): Promise<void> {
  if (isMobile) await page.getByRole('button', { name: 'Conversations' }).click();
  const row = page.getByRole('button', { name: new RegExp(`^${title}`) }).first();
  await row.click();
  // Typing before the route has settled would put the words in the conversation just left.
  await expect(row).toHaveAttribute('aria-current', 'page');
}

/** Type a question into the open conversation and press Send. */
export async function ask(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder(/Ask about a reaction/).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** A persisted question and a finished answer to it, for seeding a conversation in a given state. */
export function answered(
  question: string,
  over: { trace?: unknown[]; status?: string; error?: unknown; interrupted?: boolean } = {},
): unknown[] {
  const now = Date.now();
  return [
    { id: `u-${now}`, role: 'user', text: question, at: now - 20_000 },
    {
      id: `a-${now}`,
      role: 'assistant',
      at: now - 15_000,
      status: over.status ?? 'done',
      streamedText: '',
      finalText: 'The answer.',
      confidence: null,
      unsupportedClaims: [],
      reviewRequired: false,
      verifiedBy: null,
      degradedConnectors: [],
      partialReason: null,
      queued: false,
      trace: over.trace ?? [],
      latestPlan: null,
      latestPlanHash: null,
      latestPlanScope: null,
      endedAt: now - 10_000,
      error: over.error ?? null,
      ...(over.interrupted ? { interruptedByReload: true } : {}),
    },
  ];
}

/** A question the agent is waiting on, as a trace row. */
export const asking = (): unknown => ({
  id: 'q1',
  at: Date.now() - 11_000,
  kind: 'question',
  question: { question: 'Which solvent?', options: ['2-MeTHF', 'toluene'] },
});
