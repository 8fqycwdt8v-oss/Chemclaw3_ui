/**
 * Keys that do not fire while a chemist is typing.
 *
 * There were two `onKeyDown` handlers in the whole app before this, both bound to the control they
 * act on, so every navigation was a pointer trip. The risk in fixing that is larger than the gap:
 * a global key handler in an app whose users type `N-Boc`, `2-MeTHF` and `k` as a rate constant is
 * one careless binding away from opening a new conversation mid-sentence.
 *
 * So the properties worth pinning are the refusals, not the actions.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import { describeShortcut, useShortcuts, type Shortcut } from '../src/hooks/useShortcuts.ts';
import { ShortcutSheet } from '../src/components/ShortcutSheet.tsx';

const fired: string[] = [];

const shortcuts = (): Shortcut[] => [
  { key: 'k', mod: true, inText: true, label: 'Switch', run: () => fired.push('switch') },
  { key: 'j', mod: true, label: 'Write', run: () => fired.push('write') },
  { key: '/', mod: true, label: 'Search conversations', run: () => fired.push('search') },
  { key: 'arrowdown', alt: true, label: 'Next', run: () => fired.push('next') },
  {
    key: 'arrowdown',
    alt: true,
    shift: true,
    label: 'Next that needs you',
    run: () => fired.push('needs'),
  },
  { key: '.', mod: true, label: 'Stop', run: () => fired.push('stop') },
  { key: '?', shift: true, label: 'Show this list', run: () => fired.push('help') },
];

beforeEach(() => {
  cleanup();
  fired.length = 0;
});
afterEach(cleanup);

describe('an app-level shortcut', () => {
  it('fires on its own combination', () => {
    renderHook(() => useShortcuts(shortcuts()));

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(fired).toEqual(['switch']);
  });

  it('does not fire on the bare key', () => {
    // The whole hazard: `k` is a rate constant and a letter in half the compound names here.
    renderHook(() => useShortcuts(shortcuts()));

    fireEvent.keyDown(window, { key: 'k' });

    expect(fired).toEqual([]);
  });

  it('does not fire while the reader is in a text control', () => {
    // Belt and braces beside the modifier: a browser or an extension can swallow the modifier and
    // leave the bare key, and the composer is where that would be worst.
    renderHook(() => useShortcuts(shortcuts()));
    render(<textarea aria-label="composer" />);
    const composer = screen.getByLabelText('composer');

    fireEvent.keyDown(composer, { key: 'j', ctrlKey: true });
    fireEvent.keyDown(composer, { key: '.', ctrlKey: true });
    fireEvent.keyDown(composer, { key: '?', shiftKey: true });
    fireEvent.keyDown(composer, { key: 'ArrowDown', altKey: true });

    expect(fired).toEqual([]);
  });

  it('lets the one binding that opts in work from the composer, with the modifier only', () => {
    // After Enter sends, the caret stays in the composer; Mod+K from there is the fire-and-forget
    // flow. It inserts nothing, so it is the one chord that may.
    renderHook(() => useShortcuts(shortcuts()));
    render(<textarea aria-label="composer" />);
    const composer = screen.getByLabelText('composer');

    fireEvent.keyDown(composer, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(composer, { key: 'k' });
    fireEvent.keyDown(composer, { key: 'k', ctrlKey: true, isComposing: true });
    fireEvent.keyDown(composer, { key: 'k', ctrlKey: true, keyCode: 229 });

    expect(fired).toEqual(['switch']);
  });

  it('on macOS counts only Cmd inside a text control, where Ctrl+K deletes to the end of the line', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      renderHook(() => useShortcuts(shortcuts()));
      render(<textarea aria-label="composer" />);
      const composer = screen.getByLabelText('composer');

      fireEvent.keyDown(composer, { key: 'k', ctrlKey: true });
      expect(fired).toEqual([]);
      fireEvent.keyDown(composer, { key: 'k', metaKey: true });
      expect(fired).toEqual(['switch']);
    } finally {
      platform.mockRestore();
    }
  });

  it('keeps Alt out of the other chords and asks for it where it is declared', () => {
    renderHook(() => useShortcuts(shortcuts()));

    fireEvent.keyDown(window, { key: 'j', ctrlKey: true, altKey: true });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: '.', ctrlKey: true });

    expect(fired).toEqual(['next', 'needs', 'stop']);
  });

  it('stands down while a menu is open, which owns the arrow keys', () => {
    renderHook(() => useShortcuts(shortcuts()));
    const menu = document.createElement('div');
    menu.setAttribute('data-radix-menu-content', '');
    document.body.append(menu);
    try {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    } finally {
      menu.remove();
    }
    expect(fired).toEqual([]);
  });

  it('stands down while a modal owns the screen', () => {
    renderHook(() => useShortcuts(shortcuts()));
    document.body.setAttribute('data-scroll-locked', '1');
    try {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    } finally {
      document.body.removeAttribute('data-scroll-locked');
    }
    expect(fired).toEqual([]);
  });

  it('distinguishes bindings that differ only by a modifier', () => {
    renderHook(() => useShortcuts(shortcuts()));

    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    fireEvent.keyDown(window, { key: '?', shiftKey: true, ctrlKey: true });

    // The second names no binding — `?` is declared without the command modifier — and must do
    // nothing rather than fall through to the nearest match.
    expect(fired).toEqual(['help']);
  });

  it('stops listening when its owner unmounts', () => {
    const { unmount } = renderHook(() => useShortcuts(shortcuts()));
    unmount();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(fired).toEqual([]);
  });
});

describe('the Alt chords inside a text control', () => {
  const chords = (): Shortcut[] => [
    {
      key: 'arrowdown',
      alt: true,
      shift: true,
      inText: 'not-mac',
      label: 'Next that needs you',
      run: () => fired.push('needs'),
    },
    {
      key: 'arrowdown',
      mod: true,
      alt: true,
      inText: true,
      label: 'Next that needs you, also while typing',
      run: () => fired.push('needs-anywhere'),
    },
  ];

  it('work from the composer off macOS, where nothing in a text field answers to them', () => {
    renderHook(() => useShortcuts(chords()));
    render(
      <>
        <textarea aria-label="composer" />
        <select aria-label="pick">
          <option>a</option>
        </select>
      </>,
    );

    fireEvent.keyDown(screen.getByLabelText('composer'), {
      key: 'ArrowDown',
      altKey: true,
      shiftKey: true,
    });
    // Alt+Down opens a list in a <select>; it keeps it.
    fireEvent.keyDown(screen.getByLabelText('pick'), {
      key: 'ArrowDown',
      altKey: true,
      shiftKey: true,
    });

    expect(fired).toEqual(['needs']);
  });

  it('leave Option+Shift+arrows to the caret on a Mac, and use Cmd+Option there instead', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      renderHook(() => useShortcuts(chords()));
      render(<textarea aria-label="composer" />);
      const composer = screen.getByLabelText('composer');

      // Extends the selection by paragraph: not ours.
      fireEvent.keyDown(composer, { key: 'ArrowDown', altKey: true, shiftKey: true });
      expect(fired).toEqual([]);
      // Ctrl+Option is not the platform's own modifier there.
      fireEvent.keyDown(composer, { key: 'ArrowDown', altKey: true, ctrlKey: true });
      expect(fired).toEqual([]);
      fireEvent.keyDown(composer, { key: 'ArrowDown', altKey: true, metaKey: true });
      expect(fired).toEqual(['needs-anywhere']);
    } finally {
      platform.mockRestore();
    }
  });
});

describe('the list of shortcuts', () => {
  it('is rendered from the same array the handler runs', () => {
    // A hand-written help panel describes last month's keys. This one cannot.
    render(<ShortcutSheet shortcuts={shortcuts()} open onOpenChange={() => {}} />);

    expect(screen.getByText('Switch')).toBeTruthy();
    expect(screen.getByText(describeShortcut(shortcuts()[0] as Shortcut))).toBeTruthy();
    expect(screen.getByText('Show this list')).toBeTruthy();
  });
});

describe('how a binding is written', () => {
  it('names arrows and the Alt key', () => {
    const next = shortcuts().find((x) => x.label === 'Next that needs you') as Shortcut;
    expect(describeShortcut(next)).toMatch(/^(Alt|⌥) \+ Shift \+ ↓$/);
  });
});

describe('the app’s own bindings', () => {
  it('stop works from the composer, where the cursor is while an answer runs', async () => {
    const { appShortcuts } = await import('../src/hooks/appShortcuts.ts');
    const { useChatStore } = await import('../src/state/chatStore.ts');
    const id = useChatStore.getState().createConversation();
    const stop = vi.fn();
    useChatStore.getState().setTurn(id, {
      conversationId: id,
      messageId: 'm',
      abort: new AbortController(),
      stop,
      abandon: () => undefined,
      startedAt: 0,
    });
    window.history.pushState({}, '', `/c/${id}`);
    useChatStore.getState().setScreen(id);
    renderHook(() =>
      useShortcuts(
        appShortcuts({
          navigate: () => undefined,
          openSwitcher: () => undefined,
          showShortcuts: () => undefined,
        }),
      ),
    );
    render(<textarea aria-label="composer" />);

    fireEvent.keyDown(screen.getByLabelText('composer'), { key: '.', ctrlKey: true });

    expect(stop).toHaveBeenCalled();
    useChatStore.getState().setTurn(id, null);
  });

  it('does not stop a conversation that is not on screen', async () => {
    const { appShortcuts } = await import('../src/hooks/appShortcuts.ts');
    const { useChatStore } = await import('../src/state/chatStore.ts');
    const id = useChatStore.getState().createConversation();
    const stop = vi.fn();
    useChatStore.getState().setTurn(id, {
      conversationId: id,
      messageId: 'm',
      abort: new AbortController(),
      stop,
      abandon: () => undefined,
      startedAt: 0,
    });
    // A panel route: the last conversation opened is still the active one, but none is in front.
    window.history.pushState({}, '', '/activity');
    useChatStore.getState().setScreen(null);
    renderHook(() =>
      useShortcuts(
        appShortcuts({
          navigate: () => undefined,
          openSwitcher: () => undefined,
          showShortcuts: () => undefined,
        }),
      ),
    );

    fireEvent.keyDown(window, { key: '.', ctrlKey: true });

    expect(useChatStore.getState().activeId).toBe(id);
    expect(stop).not.toHaveBeenCalled();
    useChatStore.getState().setTurn(id, null);
  });
});
