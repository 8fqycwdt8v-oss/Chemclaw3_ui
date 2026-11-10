/**
 * The same card on the other two surfaces: the attention strip's popover and the sidebar's
 * "Needs you" rows. Each offers an expander only for a row with something to decide, keeps the
 * row's own behaviour, and loads the card only when expanded.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AttentionStrip } from '../src/components/AttentionStrip.tsx';
import { SidebarBody } from '../src/components/Sidebar.tsx';
import { api } from '../src/api/client.ts';
import { resetQueryCache } from '../src/api/queryClient.ts';
import { resetProjectsProbe } from '../src/api/projects.ts';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { resetActions } from '../src/state/inlineQueue.ts';
import { usePlanDecisions } from '../src/state/planDecisions.ts';
import { resetProjects } from '../src/state/projects.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import type { Conversation } from '../src/state/types.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = {
    auth: {
      getAccessToken: async () => null,
      handleUnauthorized: async () => false,
      mode: 'dev',
      account: { id: 'me', name: 'Me' },
    },
    ready: true,
  };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const SID = 'p'.repeat(32);
let restore: (() => void) | null = null;

const planning = (): Conversation => ({
  ...newConversation(),
  title: 'Solvent screen',
  sessionId: SID,
  lastViewedAt: Date.now(),
  messages: [
    { id: 'u', role: 'user', text: 'q', at: Date.now() - 9_000 },
    {
      id: 'a',
      role: 'assistant',
      at: Date.now() - 8_000,
      status: 'done',
      streamedText: '',
      finalText: 'Plan.',
      confidence: null,
      unsupportedClaims: [],
      reviewRequired: false,
      verifiedBy: null,
      degradedConnectors: [],
      partialReason: null,
      queued: false,
      trace: [
        { id: 't', at: Date.now() - 6_000, kind: 'approval_request', approval: { prompt: 'Ok?' } },
      ],
      latestPlan: ['x'],
      latestPlanHash: 'h1',
      latestPlanScope: [],
      endedAt: Date.now() - 5_000,
      error: null,
    },
  ],
});

beforeEach(() => {
  cleanup();
  resetQueryCache();
  resetActions();
  resetProjects();
  resetProjectsProbe();
  usePlanDecisions.getState().reset();
  useKnownJobs.getState().clear();
  restore = stubFetch(() => new Response('[]', { status: 404 })).restore;
  const c = planning();
  useChatStore.setState({
    conversations: { [c.id]: c },
    order: [c.id],
    activeId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
    awaiting: [],
    accountLock: false,
    budgetLocked: {},
    viewer: 'me',
  });
  vi.spyOn(api, 'getPlan').mockResolvedValue({
    session_id: SID,
    plan_hash: 'h1',
    plan: ['Run xTB on the aryl bromide'],
    scope: ['compute_pka'],
    mode: 'plan_only',
    approved: false,
    decided_by: null,
    author: null,
  });
});
afterEach(() => {
  cleanup();
  restore?.();
  resetActions();
  vi.restoreAllMocks();
});

describe('the attention strip', () => {
  it('expands a row in the popover without choosing it, and reads the plan only then', async () => {
    render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: '1 needs you' }), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    expect(api.getPlan).not.toHaveBeenCalled();
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /Expand to decide/ }));
    expect(await screen.findByText('Run xTB on the aryl bromide')).toBeTruthy();
    // Still open: expanding is not choosing a conversation.
    expect(screen.getByRole('menu')).toBeTruthy();
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    expect(document.activeElement).not.toBe(approve);
  });
});

describe('the sidebar strip', () => {
  it('has a touch-sized expander per decidable row that keeps the row link', async () => {
    render(
      <MemoryRouter>
        <SidebarBody />
      </MemoryRouter>,
    );
    const strip = screen.getByRole('list', { name: 'Needs you' });
    const expander = within(strip).getByRole('button', { name: /Expand to decide/ });
    expect(expander.getAttribute('aria-expanded')).toBe('false');
    expect(strip.querySelector('[data-row-main]')?.textContent).toMatch(/Solvent screen/);
    expect(api.getPlan).not.toHaveBeenCalled();
    fireEvent.click(expander);
    expect(await within(strip).findByText('Run xTB on the aryl bromide')).toBeTruthy();
    expect(expander.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(strip).getByRole('button', { name: /^Collapse/ }));
    expect(within(strip).queryByText('Run xTB on the aryl bromide')).toBeNull();
  });
});
