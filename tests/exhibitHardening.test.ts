/**
 * The artefact client's refusals read for what they are on these routes, file names a chemist can
 * trust, an SDF another package can import, nulls the contract allows, and a deleted conversation
 * taking its pane state with it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, filenameFrom, safeFileName } from '../src/api/client.ts';
import { ApiError, StaleRevisionError } from '../src/api/errors.ts';
import { decodeExhibitView } from '../shared/exhibits.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { refsOf, useExhibitPane } from '../src/state/exhibitPane.ts';
import { applyDraft, draftsOf, useExhibitDrafts } from '../src/state/exhibitDrafts.ts';
import { documentEditOf, setDocumentEdit, useExhibitEdits } from '../src/state/exhibitEdits.ts';
import { stubFetch } from './helpers.ts';
import { VIEW } from './exhibitFixtures.ts';

vi.mock('../src/chem/rdkit.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/chem/rdkit.ts')>()),
  molblockOf: async () => `\n     RDKit          2D\n\n  1  0  0  0\nM  END\n`,
}));

const SID = 'a'.repeat(32);
const XID = VIEW.exhibit_id;
const auth = async (): Promise<string | null> => null;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('the artefact list', () => {
  it('reads only an absent route as “off”, and a gone session as the failure it is', async () => {
    const stub = stubFetch(() => json(404, { detail: 'unknown session' }));
    restore = stub.restore;
    const err = await api.listExhibits(SID, auth).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).kind).toBe('session_not_found');
  });

  it('still reads the BFF’s own refusal as a deployment without artefacts', async () => {
    const stub = stubFetch(() => json(404, { detail: 'not found' }));
    restore = stub.restore;
    await expect(api.listExhibits(SID, auth)).resolves.toMatchObject({ enabled: false });
  });
});

describe('an artefact write’s refusals', () => {
  const edit = { parentRevision: 2, spec: VIEW.raw_spec as never, changeNote: '' };

  it('reads an uncoded 409 on the revision route as “moved”, with no head guessed', async () => {
    const stub = stubFetch(() => json(409, { detail: 'conflict' }));
    restore = stub.restore;
    const err = await api.postExhibitRevision(SID, XID, edit, auth).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleRevisionError);
    expect((err as StaleRevisionError).headRevision).toBeNull();
  });

  it('gives a refused spec its own kind, not a message’s length', async () => {
    const stub = stubFetch(() => json(422, { detail: 'columns: at least one column' }));
    restore = stub.restore;
    const err = await api.postExhibitRevision(SID, XID, edit, auth).catch((e: unknown) => e);
    expect((err as ApiError).kind).toBe('invalid_spec');
    expect((err as ApiError).message).toContain('at least one column');

    const pinned = await api
      .createExhibit(
        SID,
        {
          kind: 'result',
          title: 't',
          spec: { kind: 'result', result_ref: 'c'.repeat(64), tool: 't' },
        },
        auth,
      )
      .catch((e: unknown) => e);
    expect((pinned as ApiError).kind).toBe('invalid_spec');
  });
});

describe('a saved file’s name', () => {
  it('drops control characters and bidi overrides that disguise an extension', () => {
    // `report‮txt.html` displays as `reportlmth.txt`.
    expect(filenameFrom("attachment; filename*=UTF-8''report%E2%80%AEtxt.html", 'x')).toBe(
      'reporttxt.html',
    );
    expect(filenameFrom("attachment; filename*=UTF-8''a%00b%0Ac.csv", 'x')).toBe('abc.csv');
  });

  it('is never hidden, never a device, never empty', () => {
    expect(safeFileName('.bashrc', 'f')).toBe('bashrc');
    expect(safeFileName('table. . ', 'f')).toBe('table');
    expect(safeFileName('NUL.csv', 'f')).toBe('_NUL.csv');
    expect(safeFileName('...', 'f')).toBe('f');
    expect(safeFileName('x'.repeat(300), 'f')).toHaveLength(120);
  });
});

describe('an SDF made here', () => {
  it('leaves out a property with no value or no name rather than writing “null”', async () => {
    const { sdfOf } = await import('../src/components/exhibits/exports.ts');
    const made = await sdfOf([
      { smiles: 'CCO', label: 'ethanol', props: { yield: 82, gone: null, '': 'x' } },
    ]);
    expect('sdf' in made).toBe(true);
    const sdf = (made as { sdf: string }).sdf;
    expect(sdf).toContain('>  <yield>\n82\n');
    expect(sdf).not.toContain('null');
    expect(sdf).not.toContain('<>');
  });
});

describe('nulls the contract allows', () => {
  it('reads a geometry and a table that spell out their absent fields as null', () => {
    const geometry = {
      kind: 'geometry',
      format: 'xyz',
      xyz: '1\n\nH 0 0 0\n',
      source: null,
      structure_id: null,
      energy_hartree: null,
    };
    expect(decodeExhibitView({ ...VIEW, kind: 'geometry', spec: geometry }).spec?.kind).toBe(
      'geometry',
    );
    const table = { ...VIEW.raw_spec, rows_from: null };
    expect(decodeExhibitView({ ...VIEW, raw_spec: table }).raw_spec?.kind).toBe('table');
  });
});

describe('deleting a conversation', () => {
  beforeEach(() => {
    useChatStore.getState().clearAll();
  });

  it('takes its chips, its focus, its drafts and its unsaved edits with it', () => {
    const conversationId = useChatStore.getState().activeId!;
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        [conversationId]: { ...s.conversations[conversationId]!, sessionId: SID },
      },
    }));
    useExhibitPane.getState().addRef(conversationId, { exhibit_id: XID, revision: 2 });
    useExhibitPane.getState().focusOnly(SID, XID);
    applyDraft(SID, {
      type: 'exhibit_draft',
      op: 'create',
      call_id: 'c1',
      exhibit_id: '',
      kind: 'document',
      title: 'Draft',
      markdown: 'text',
    } as never);
    setDocumentEdit(SID, XID, { text: 'mine', base: 2, from: 'theirs', note: '' });

    useChatStore.getState().deleteConversation(conversationId);

    expect(refsOf(useExhibitPane.getState(), conversationId)).toEqual([]);
    expect(useExhibitPane.getState().focus[SID]).toBeUndefined();
    expect(draftsOf(useExhibitDrafts.getState(), SID)).toEqual([]);
    expect(documentEditOf(useExhibitEdits.getState(), SID, XID)).toBeNull();
  });
});
