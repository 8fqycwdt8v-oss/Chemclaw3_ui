/**
 * Deciding a plan and answering a question from the lists (here the activity board): the card
 * reads the plan when expanded, Approve waits for the steps, a choice is held in the undo window
 * and only then sent bound to the hash shown, and each refusal reads as what it is.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ActivityBoard } from '../src/components/ActivityBoard.tsx';
import { api } from '../src/api/client.ts';
import type { PlanStatus } from '../src/api/client.ts';
import { ApiError } from '../src/api/errors.ts';
import { resetQueryCache } from '../src/api/queryClient.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { UNDO_MS, actionOf, resetActions } from '../src/state/inlineQueue.ts';
import { usePlanDecisions } from '../src/state/planDecisions.ts';
import { resetProjects } from '../src/state/projects.ts';
import { resetActivityProbe } from '../src/api/activity.ts';
import { useActivitySnapshot } from '../src/state/activitySync.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import type { AssistantMessage, Conversation } from '../src/state/types.ts';

const me = { id: 'me', name: 'Me' };
vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = {
    auth: {
      getAccessToken: async () => 'token',
      handleUnauthorized: async () => false,
      mode: 'dev',
      account: { id: 'me', name: 'Me' },
    },
    ready: true,
  };
  return { useAuth: () => value, useIsReviewer: () => true };
});
void me;

const now = Date.now();
const SID = 'c'.repeat(32);
const ASK_SID = 'd'.repeat(32);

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
  sessionId: string,
  title: string,
  last: AssistantMessage,
): Conversation => ({
  id,
  sessionId,
  sessionOrigin: 'local',
  title,
  createdAt: 0,
  updatedAt: now - 5_000,
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [{ id: 'u1', role: 'user', text: 'q', at: now - 10_000 }, last],
  contextLost: false,
});

const approval = [
  { id: 't', at: now - 6_000, kind: 'approval_request' as const, approval: { prompt: 'Approve?' } },
];

const status = (over: Partial<PlanStatus> = {}): PlanStatus => ({
  session_id: SID,
  plan_hash: 'h1',
  plan: ['Run xTB on the aryl bromide', 'Record the comparison'],
  scope: ['compute_pka'],
  mode: 'plan_only',
  approved: false,
  decided_by: null,
  author: null,
  ...over,
});

const request = {
  request_id: 'r1',
  session_id: ASK_SID,
  subject: 'Measured yield for batch 7',
  rationale: 'The campaign is paused until a yield is entered.',
  kind: 'campaign_yield',
  state: 'waiting',
  requested_by: 'bo-campaign',
  asked_of: 'me',
  created_at: new Date(now - 3_600_000).toISOString(),
  due_at: '',
  reminders: 0,
};

const show = (): void => {
  render(
    <MemoryRouter>
      <ActivityBoard />
    </MemoryRouter>,
  );
};

const expand = async (): Promise<HTMLElement> => {
  fireEvent.click(screen.getAllByRole('button', { name: 'Review and decide' })[0] as HTMLElement);
  return screen
    .findByRole('region', { name: /Decide|Plan|Question/ })
    .catch(() => document.querySelector('[data-inline-card]') as HTMLElement);
};

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetQueryCache();
  resetActions();
  resetProjects();
  resetActivityProbe();
  useActivitySnapshot.setState({ result: null, at: 0 });
  useKnownJobs.getState().clear();
  usePlanDecisions.getState().reset();
  vi.spyOn(api, 'listPendingRequests').mockResolvedValue({
    count: 1,
    requests: [request],
    total_routed_to_you: 1,
    truncated: false,
    verdict: '',
  });
  const list = [
    conv(
      'plan',
      SID,
      'Plan one',
      reply({ trace: approval, latestPlan: ['x'], latestPlanHash: 'h1', latestPlanScope: [] }),
    ),
  ];
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
    accountLock: false,
    budgetLocked: {},
    viewer: 'me',
  });
});
afterEach(() => {
  resetActions();
  cleanup();
  vi.useRealTimers();
});

describe('deciding a plan inline', () => {
  it('reads the plan only when expanded, and keeps Approve off until the steps show', async () => {
    const read = vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    show();
    expect(read).not.toHaveBeenCalled();
    await expand();
    expect(await screen.findByText('Run xTB on the aryl bromide')).toBeTruthy();
    expect(screen.getByText(/compute_pka/)).toBeTruthy();
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    // Nothing is focused by default: neither choice, nor the row.
    expect(document.activeElement).not.toBe(approve);
  });

  it('holds the choice for the undo window, then sends it bound to the hash shown', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    const decide = vi.spyOn(api, 'decidePlan').mockResolvedValue();
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(screen.getByText(/sending in/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Undo/ })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS - 100));
    expect(decide).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(decide.mock.calls[0]?.slice(0, 3)).toEqual([SID, true, 'h1']);
    expect(usePlanDecisions.getState().byHash['h1']).toBe('approved');
  });

  it('sends nothing after Undo', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    const decide = vi.spyOn(api, 'decidePlan').mockResolvedValue();
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeTruthy();
  });

  it('takes the choice back on Escape in the window', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    fireEvent.keyDown(screen.getByRole('button', { name: /Undo/ }), { key: 'Escape' });
    expect(actionOf(`plan:${SID}:h1`)).toBeUndefined();
  });

  it('shows no buttons for a plan only someone else may decide', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status({ author: 'anna@example.org' }));
    show();
    await expand();
    expect(await screen.findByText(/Waiting for anna@example.org/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve plan' })).toBeNull();
  });

  it('says so when someone decided it elsewhere (409 on an unchanged plan)', async () => {
    const read = vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    vi.spyOn(api, 'decidePlan').mockRejectedValue(new ApiError('plan_changed', 'moved', 409));
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    read.mockResolvedValue(status({ approved: true, decided_by: 'someone' }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(await screen.findByText('Already decided elsewhere.')).toBeTruthy();
  });

  it('refuses stale data: a changed plan is re-read, shown, and not decided', async () => {
    const read = vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    const decide = vi
      .spyOn(api, 'decidePlan')
      .mockRejectedValue(new ApiError('plan_changed', 'moved', 409));
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    // The service now holds a different plan.
    read.mockResolvedValue(status({ plan_hash: 'h2', plan: ['A different step'] }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(await screen.findByText('A different step')).toBeTruthy();
    expect(screen.getAllByText(/plan changed/i).length).toBeGreaterThan(0);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(usePlanDecisions.getState().byHash).toEqual({});
  });

  it('reads a 403 as "you can’t decide this" and offers retry for a server error', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    const decide = vi
      .spyOn(api, 'decidePlan')
      .mockRejectedValueOnce(new ApiError('capacity', 'The service failed.', 503))
      .mockRejectedValueOnce(new ApiError('forbidden', 'Not yours.', 403));
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let approve = screen.getByRole('button', { name: 'Approve plan' });
    await waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(approve);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(await screen.findByText(/Not sent/)).toBeTruthy();
    expect(decide).toHaveBeenCalledTimes(1);
    approve = screen.getByRole('button', { name: 'Retry approve' });
    fireEvent.click(approve);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(await screen.findByText(/You can’t decide this/)).toBeTruthy();
  });

  it('disables the choices, with a reason, when the budget is spent', async () => {
    vi.spyOn(api, 'getPlan').mockResolvedValue(status());
    useChatStore.setState({ accountLock: 'budget_exhausted' });
    show();
    await expand();
    await screen.findByText('Run xTB on the aryl bromide');
    expect(
      (screen.getByRole('button', { name: 'Approve plan' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(/budget is spent/)).toBeTruthy();
  });
});

describe('answering a question inline', () => {
  beforeEach(() => {
    const asking = conv('ask', ASK_SID, 'Yield question', reply({}));
    useChatStore.setState({ conversations: { ask: asking }, order: ['ask'] });
    useKnownJobs.getState().noteAwaitingRequest('r1', ASK_SID, true);
  });

  it('shows the question and sends the answer after the undo window', async () => {
    const answer = vi.spyOn(api, 'answerPendingRequest').mockResolvedValue();
    show();
    await expand();
    expect(await screen.findByText('Measured yield for batch 7')).toBeTruthy();
    const input = screen.getByLabelText('Your answer');
    fireEvent.change(input, { target: { value: '82' } });
    // Enter in the field does not send.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByText(/sending in/)).toBeNull();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(screen.getByText(/sending in/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    expect(answer.mock.calls[0]?.slice(0, 2)).toEqual(['r1', { value: 82 }]);
  });

  it('turns a 409 into "already decided elsewhere"', async () => {
    vi.spyOn(api, 'answerPendingRequest').mockRejectedValue(
      new ApiError('turn_in_flight', 'x', 409),
    );
    show();
    await expand();
    await screen.findByText('Measured yield for batch 7');
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'ok' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(await screen.findByText('Already decided elsewhere.')).toBeTruthy();
  });

  it('says nothing is waiting when the list does not hold it (routed elsewhere)', async () => {
    vi.spyOn(api, 'listPendingRequests').mockResolvedValue({
      count: 0,
      requests: [],
      total_routed_to_you: 0,
      truncated: false,
      verdict: '',
    });
    show();
    await expand();
    expect(await screen.findByText(/Nothing here is waiting on your answer/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    void within;
  });
});
