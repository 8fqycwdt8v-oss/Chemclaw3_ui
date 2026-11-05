/**
 * A picture of a structure is an attachment like any other file, but its notice says what it is for:
 * the service keeps it as an image the structure reader can be asked about, and it has no rows.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Composer } from '../src/components/Composer.tsx';
import { useChatStore } from '../src/state/chatStore.ts';
import { useEntityStore } from '../src/chem/entities.ts';

vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({ auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true }),
}));

const uploadAttachment = vi.fn(async (_session: string, file: File) => ({
  name: file.name,
  rows: 0,
}));

vi.mock('../src/api/client.ts', () => ({
  api: {
    listProfiles: async () => [],
    uploadAttachment: (...args: unknown[]) => uploadAttachment(...(args as [string, File])),
  },
}));

const A = 'conv-A';

const pick = (container: HTMLElement, file: File): void => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

beforeEach(() => {
  cleanup();
  uploadAttachment.mockClear();
  useEntityStore.getState().clear();
  useChatStore.setState({
    conversations: {
      [A]: {
        id: A,
        sessionId: 'a'.repeat(32),
        sessionOrigin: 'local' as const,
        title: A,
        createdAt: 0,
        updatedAt: 0,
        messages: [],
        contextLost: false,
      },
    },
    order: [A],
    activeId: A,
    drafts: {},
    sessionProfiles: {},
    turns: {},
    budgetLocked: {},
    accountLock: false,
    heldSends: {},
    banners: {},
    accountBanner: null,
  });
});

afterEach(cleanup);

describe('uploading a picture of a structure', () => {
  it('offers PNG and JPEG in the file picker', () => {
    const { container } = render(<Composer conversationId={A} />);
    const accept = (container.querySelector('input[type="file"]') as HTMLInputElement).accept;
    for (const kind of ['.png', '.jpg', '.jpeg', 'image/png', 'image/jpeg']) {
      expect(accept.split(',')).toContain(kind);
    }
  });

  it('uploads the image as an attachment and says how to use it', async () => {
    const { container } = render(<Composer conversationId={A} />);
    pick(
      container,
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'scheme.png', { type: 'image/png' }),
    );

    expect(
      await screen.findByText('Attached scheme.png. Ask to read the structure in it.'),
    ).toBeTruthy();
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
    expect(uploadAttachment.mock.calls[0]?.[1].name).toBe('scheme.png');
  });

  it('keeps the table notice for a document', async () => {
    uploadAttachment.mockImplementationOnce(async (_s: string, file: File) => ({
      name: file.name,
      rows: 3,
    }));
    const { container } = render(<Composer conversationId={A} />);
    pick(container, new File(['a,b\n1,2\n3,4\n5,6'], 'screen.csv'));

    expect(await screen.findByText('Attached screen.csv (3 rows).')).toBeTruthy();
  });
});
