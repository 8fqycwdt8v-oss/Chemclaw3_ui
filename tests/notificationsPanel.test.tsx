/**
 * The notices the session raised stay findable after they time out, the account menu is where the
 * notification settings and the reset live, and a notification says nothing of the content unless
 * the person opted in.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { TopBar } from '../src/components/TopBar.tsx';
import NotificationsPanel from '../src/components/NotificationsPanel.tsx';
import { monogramOf } from '../src/components/chem/ProjectDot.tsx';
import { kindLabel } from '../src/lib/format.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';
import { forgetLocalHistory, useChatStore } from '../src/state/chatStore.ts';
import { usePrefsStore } from '../src/state/prefsStore.ts';
import { MAX_HISTORY, unreadCount, useToasts } from '../src/state/toasts.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = {
    auth: { getAccessToken: async () => null, mode: 'dev', account: null },
    ready: true,
    refresh: () => undefined,
    failure: null,
  };
  return { useAuth: () => value, useIsReviewer: () => true };
});

let restore: (() => void) | null = null;

beforeEach(() => {
  cleanup();
  restore = stubFetch(() => new Response('{}', { status: 200 })).restore;
  useToasts.getState().clear();
  useChatStore.setState({ banners: {}, accountBanner: null, notifyOnJobComplete: false });
});
afterEach(() => {
  cleanup();
  restore?.();
  setNavigator(null);
});

describe('the notice history', () => {
  it('lists what timed out, newest first, each with the way back to its conversation', () => {
    const navigate = vi.fn();
    setNavigator(navigate);
    useToasts.getState().push({
      id: 'a',
      tone: 'ok',
      kind: 'answer',
      title: 'Answer ready',
      body: 'Ligand screen: yield 82 %',
      conversationId: 'c1',
    });
    useToasts.getState().push({
      id: 'b',
      tone: 'danger',
      kind: 'job_failed',
      title: 'Calculation failed',
      body: 'Out of memory',
      conversationId: 'c2',
    });
    // Both have been dismissed from the stack; the history keeps them.
    useToasts.getState().dismiss('a');
    useToasts.getState().dismiss('b');
    render(<NotificationsPanel open onOpenChange={() => undefined} />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('Calculation failed');
    expect(items[1]?.textContent).toContain('Answer ready');
    // A distinct word per outcome, not only a tone.
    expect(items[0]?.textContent).not.toContain('Answer');
    fireEvent.click(screen.getAllByRole('button', { name: /^Open/ })[1] as HTMLElement);
    expect(navigate).toHaveBeenCalledWith('/c/c1');
  });

  it('says so when there is nothing yet, and shows the notification settings', () => {
    render(<NotificationsPanel open onOpenChange={() => undefined} />);
    expect(screen.getByText(/Nothing yet/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
  });
});

describe('the notifications panel', () => {
  it('has a visible title and a Close button, and reading it clears the unread count', async () => {
    const onOpenChange = vi.fn();
    useToasts.getState().push({
      id: 'a',
      tone: 'ok',
      kind: 'answer',
      title: 'Answer ready',
      body: 'x',
      conversationId: 'c1',
    });
    expect(unreadCount(useToasts.getState())).toBe(1);
    render(<NotificationsPanel open onOpenChange={onOpenChange} />);
    const title = screen.getByRole('heading', { name: 'Notifications' });
    expect(title.className).not.toContain('sr-only');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(unreadCount(useToasts.getState())).toBe(0);
  });
});

describe('the bell', () => {
  const bar = () =>
    render(
      <MemoryRouter>
        <TopBar />
      </MemoryRouter>,
    );

  it('counts what came after the list was last opened, and opens the list', async () => {
    bar();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
    act(() => {
      for (const id of ['a', 'b']) {
        useToasts.getState().push({
          id,
          tone: 'ok',
          kind: 'answer',
          title: 'Answer ready',
          body: id,
          conversationId: id,
        });
      }
    });
    const bell = screen.getByRole('button', { name: 'Notifications, 2 new' });
    expect(bell.textContent).toBe('2');
    fireEvent.click(bell);
    expect(await screen.findByRole('dialog', { name: 'Notifications' })).toBeTruthy();
    // Opening it is reading it.
    expect(unreadCount(useToasts.getState())).toBe(0);
  });
});

describe('what the history keeps', () => {
  const notice = (id: string, at: number) => ({
    id,
    tone: 'ok' as const,
    kind: 'answer' as const,
    title: 'Answer ready',
    body: id,
    conversationId: id,
    at,
  });

  it('survives a reload for the account, bounded, and is forgotten with the rest on reset', () => {
    useToasts.getState().hydrate('oid-1');
    for (let i = 0; i < MAX_HISTORY + 5; i += 1)
      useToasts.getState().push(notice(`n${i}`, 1_000 + i));
    useToasts.getState().markSeen();
    const kept = JSON.parse(localStorage.getItem('chemclaw3.notices.v1.oid-1') ?? 'null') as {
      history: unknown[];
    };
    expect(kept.history).toHaveLength(MAX_HISTORY);

    // A reload: the store starts empty and the account's slot is read.
    useToasts.setState({ items: [], history: [], seenAt: 0 });
    useToasts.getState().hydrate('oid-1');
    expect(useToasts.getState().history).toHaveLength(MAX_HISTORY);
    expect(useToasts.getState().history[0]?.id).toBe(`n${MAX_HISTORY + 4}`);
    expect(unreadCount(useToasts.getState())).toBe(0);
    // Another account does not see it.
    useToasts.getState().hydrate('oid-2');
    expect(useToasts.getState().history).toEqual([]);

    forgetLocalHistory();
    expect(localStorage.getItem('chemclaw3.notices.v1.oid-1')).toBeNull();
  });

  it('does not trust what storage hands back', () => {
    localStorage.setItem(
      'chemclaw3.notices.v1.oid-3',
      JSON.stringify({ history: [{ id: 5 }, null, notice('ok', 5)], seenAt: 'x' }),
    );
    useToasts.getState().hydrate('oid-3');
    expect(useToasts.getState().history.map((t) => t.id)).toEqual(['ok']);
    expect(useToasts.getState().seenAt).toBe(0);
    localStorage.removeItem('chemclaw3.notices.v1.oid-3');
  });
});

describe('the account menu', () => {
  const openMenu = async () => {
    render(
      <MemoryRouter>
        <TopBar />
      </MemoryRouter>,
    );
    fireEvent.pointerDown(
      await screen.findByRole('button', { name: /Account and build details/ }),
      {
        button: 0,
        ctrlKey: false,
      },
    );
  };

  it('holds Notifications and Reset app, which the sidebar footer no longer does', async () => {
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Notifications' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Reset app/ })).toBeTruthy();
  });

  it('opens the notifications panel from the menu', async () => {
    await openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Notifications' }));
    expect(await screen.findByRole('heading', { name: 'Recent' })).toBeTruthy();
  });
});

describe('details in notifications', () => {
  it('are off by default, and the opt-in is its own switch shown once notifying is on', () => {
    expect(usePrefsStore.getState().notifyDetails).toBe(false);
    (globalThis as Record<string, unknown>).Notification = class {
      static permission = 'granted';
    };
    useChatStore.setState({ notifyOnJobComplete: true });
    render(<NotificationsPanel open onOpenChange={() => undefined} />);
    const details = screen.getByRole('switch', { name: /Show details in notifications/ });
    expect(details.getAttribute('aria-checked')).toBe('false');
    // The switch is described by a hint that exists, which is where the privacy note lives.
    const hint = document.getElementById(details.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent?.length ?? 0).toBeGreaterThan(0);
    fireEvent.click(details);
    expect(usePrefsStore.getState().notifyDetails).toBe(true);
    usePrefsStore.getState().setNotifyDetails(false);
    delete (globalThis as Record<string, unknown>).Notification;
  });
});

describe('words for what a run is', () => {
  it('reads a job kind the way a chemist would say it, and never raw', () => {
    expect(kindLabel('dft_optimization')).toBe('DFT optimisation');
    expect(kindLabel('xtb_opt')).toBe('xTB opt');
    expect(kindLabel('constructor')).toBe('Constructor');
    expect(kindLabel('__proto__')).toBe('__proto__');
    expect(kindLabel('conformer-search')).toBe('Conformer search');
    expect(kindLabel('')).toBe('Calculation');
    expect(kindLabel('some_new_kind')).toBe('Some new kind');
  });

  it('puts a project in two letters', () => {
    expect(monogramOf('Suzuki coupling screen')).toBe('SC');
    expect(monogramOf('Q4')).toBe('Q4');
    expect(monogramOf('Buchwald')).toBe('BU');
    expect(monogramOf('  ')).toBe('');
  });
});
