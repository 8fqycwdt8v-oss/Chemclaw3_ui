/**
 * The notices the session raised stay findable after they time out, the account menu is where the
 * notification settings and the reset live, and a notification says nothing of the content unless
 * the person opted in.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { TopBar } from '../src/components/TopBar.tsx';
import NotificationsPanel from '../src/components/NotificationsPanel.tsx';
import { monogramOf } from '../src/components/chem/ProjectDot.tsx';
import { kindLabel } from '../src/lib/format.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { usePrefsStore } from '../src/state/prefsStore.ts';
import { useToasts } from '../src/state/toasts.ts';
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
