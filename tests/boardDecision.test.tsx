/**
 * Deciding a plan from the activity board: the row offers it only for a plan (not a question), the
 * dialog holds the conversation's own plan card (steps, scope, both choices confirmed), the
 * decision binds to the plan hash shown, and the row stops asking once it is recorded.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ActivityBoard } from '../src/components/ActivityBoard.tsx';
import { api } from '../src/api/client.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { usePlanDecisions } from '../src/state/planDecisions.ts';
import { resetProjects } from '../src/state/projects.ts';
import { resetActivityProbe } from '../src/api/activity.ts';
import { useActivitySnapshot } from '../src/state/activitySync.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import type { AssistantMessage, Conversation } from '../src/state/types.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = {
    auth: { getAccessToken: async () => 'token', mode: 'dev', account: { id: 'me', name: 'Me' } },
    ready: true,
  };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const now = Date.now();
const SID = 'c'.repeat(32);

const reply = (over: Partial<AssistantMessage>): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: now - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'Here is a plan.',
  confidence: null,
  unsupportedClaims: [],
  reviewRequired: false,
  verifiedBy: null,
  degradedConnectors: [],
  partialReason: null,
  queued: false,
  trace: [],
  latestPlan: null,
  latestPlanHash: null,
  latestPlanScope: null,
  endedAt: now - 5_000,
  error: null,
  ...over,
});

const conv = (
  id: string,
  title: string,
  trace: AssistantMessage['trace'],
  plan = true,
): Conversation => ({
  id,
  sessionId: id === 'plan' ? SID : id.padEnd(32, '0'),
  sessionOrigin: 'local',
  title,
  createdAt: 0,
  updatedAt: now - 5_000,
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [
    { id: 'u1', role: 'user', text: 'q', at: now - 10_000 },
    reply({
      trace,
      ...(plan
        ? {
            latestPlan: ['Run xTB on the aryl bromide'],
            latestPlanHash: 'h1',
            latestPlanScope: ['compute_pka'],
          }
        : {}),
    }),
  ],
  contextLost: false,
});

const approval = [
  { id: 't', at: now - 6_000, kind: 'approval_request' as const, approval: { prompt: 'Approve?' } },
];
const question = [
  {
    id: 'q',
    at: now - 6_000,
    kind: 'question' as const,
    question: { question: 'Which?', options: [] },
  },
];

const show = (): void => {
  render(
    <MemoryRouter>
      <ActivityBoard />
    </MemoryRouter>,
  );
};

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetProjects();
  resetActivityProbe();
  useActivitySnapshot.setState({ result: null, at: 0 });
  useKnownJobs.getState().clear();
  usePlanDecisions.getState().reset();
  const list = [conv('plan', 'Plan one', approval), conv('ask', 'Question one', question, false)];
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
  });
});
afterEach(cleanup);

describe('deciding a plan from the board', () => {
  it('offers it for a plan and not for a question', () => {
    show();
    expect(screen.getAllByRole('button', { name: 'Review and decide' })).toHaveLength(1);
  });

  it('shows the plan and its scope, binds to the hash, and offers the conversation after', async () => {
    const decide = vi.spyOn(api, 'decidePlan').mockResolvedValue();
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Review and decide' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Run xTB on the aryl bromide')).toBeTruthy();
    expect(within(dialog).getByText(/compute_pka/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve plan' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Approve plan' }));

    await waitFor(() => expect(decide).toHaveBeenCalled());
    expect(decide.mock.calls[0]?.slice(0, 3)).toEqual([SID, true, 'h1']);
    expect(usePlanDecisions.getState().byHash['h1']).toBe('approved');
    // The row no longer asks (its button is gone behind the dialog, which stays to show the result).
    await waitFor(() =>
      expect(
        screen.queryAllByRole('button', { name: 'Review and decide', hidden: true }),
      ).toHaveLength(0),
    );
    // The card offers the conversation, not a message into whatever composer happens to exist.
    expect(
      await within(dialog).findByRole('button', { name: 'Open the conversation' }),
    ).toBeTruthy();
  });

  it('records nothing when the decision fails', async () => {
    vi.spyOn(api, 'decidePlan').mockRejectedValue(new Error('network down'));
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Review and decide' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Decline' }));
    await within(dialog).findByRole('alert');
    expect(usePlanDecisions.getState().byHash).toEqual({});
  });
});
