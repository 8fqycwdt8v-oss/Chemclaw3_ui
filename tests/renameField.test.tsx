/**
 * How an inline name edit ends decides where focus goes next: a key keeps the person in the list,
 * a click elsewhere leaves focus where they clicked.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RenameField } from '../src/components/Sidebar.tsx';
import { focusSoon } from '../src/lib/focus.ts';

afterEach(cleanup);

describe('the inline name field', () => {
  it('reports Enter and Escape as keyed, and a blur as not', () => {
    const done = vi.fn();
    const { rerender } = render(<RenameField initial="Old" onDone={done} />);
    fireEvent.keyDown(screen.getByLabelText('Conversation name'), { key: 'Escape' });
    expect(done).toHaveBeenLastCalledWith(null, true);

    rerender(<RenameField key="b" initial="Old" onDone={done} />);
    const input = screen.getByLabelText('Conversation name') as HTMLInputElement;
    input.value = 'New';
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(done).toHaveBeenLastCalledWith('New', true);

    rerender(<RenameField key="c" initial="Old" onDone={done} />);
    fireEvent.blur(screen.getByLabelText('Conversation name'));
    expect(done).toHaveBeenLastCalledWith('Old', false);
  });
});

describe('handing focus on', () => {
  it('focuses a control that appeared after the one that held it was removed', async () => {
    const holder = document.createElement('input');
    document.body.append(holder);
    holder.focus();
    holder.remove();
    const target = document.createElement('button');
    target.setAttribute('data-x', '');
    document.body.append(target);
    focusSoon('[data-x]');
    await vi.waitFor(() => expect(document.activeElement).toBe(target));
    target.remove();
  });
});
