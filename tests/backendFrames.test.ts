// @vitest-environment node

/**
 * The frames core pins byte for byte (`tests/fixtures/turn_event_frames.json`) and the field table
 * it publishes with them (`turn_events_contract.json`), read from the Chemclaw3 checkout at the
 * commit `contracts/core.lock` names, must pass this UI's decoder with every field intact.
 *
 * It guards drift the pinned document cannot show: a sample core sends that `normalizeEvent`
 * drops, narrows or renames. Without a checkout the suite is skipped out loud; with
 * `CHEMCLAW3_REQUIRED=1` (CI) a missing checkout fails it.
 */

import { describe, expect, it } from 'vitest';
import { coreFileAtPin } from '../scripts/contract-check.mjs';
import { readLock } from '../scripts/lib/contractLock.mjs';
import { normalizeEvent } from '../shared/events.ts';
import { EVENT_ENUMS, EVENT_SCHEMAS, type TurnEventKind } from '../shared/generated/events.ts';

const REQUIRED = process.env.CHEMCLAW3_REQUIRED === '1';
const lock = readLock();

function pinned(file: string): unknown {
  const found = coreFileAtPin(lock, REQUIRED, `tests/fixtures/${file}`);
  if ('problem' in found) {
    if (REQUIRED) throw new Error(`cannot read core's ${file} at ${lock.commit}: ${found.problem}`);
    return null;
  }
  return JSON.parse(found.text);
}

const frames = pinned('turn_event_frames.json') as Record<
  string,
  { data: string; event: string }
> | null;
const table = pinned('turn_events_contract.json') as {
  error_codes: string[];
  members: Record<string, Record<string, string>>;
} | null;

if (!frames || !table) {
  console.warn(
    `backendFrames SKIPPED: no Chemclaw3 checkout holding ${lock.commit} (CHEMCLAW3_DIR)`,
  );
}

describe.skipIf(!frames || !table)("core's pinned frames, read by this UI's decoder", () => {
  const samples = Object.entries(frames ?? {});

  it('has samples for the frames the seams depend on', () => {
    const names = new Set(samples.map(([name]) => name));
    for (const name of ['job_failed/cancelled', 'stream_ready/full', 'error/budget'])
      expect(names, `${name} is gone from core's golden frames`).toContain(name);
  });

  it.each(samples)('admits %s with every field it carries', (name, frame) => {
    const raw = JSON.parse(frame.data) as Record<string, unknown>;
    const event = normalizeEvent(raw, frame.event);
    expect(event, `${name} was dropped by normalizeEvent`).not.toBeNull();
    expect(event?.type).toBe(frame.event);
    expect(event).toMatchObject(raw);
  });

  it('reads the seams the UI acts on: a cancelled ending, a session on a frame, an error scope', () => {
    const read = (name: string) => normalizeEvent(JSON.parse(frames?.[name]?.data ?? '{}'));
    expect(read('job_failed/cancelled')).toMatchObject({
      type: 'job_failed',
      outcome: 'cancelled',
      session_id: 's-1',
    });
    expect(read('job_started/full')).toMatchObject({ job_id: 'qm-1', session_id: 's-1' });
    expect(read('stream_ready/full')).toEqual({ type: 'stream_ready', cursor: '120-45' });
    expect(read('error/budget')).toMatchObject({ code: 'budget_exhausted', scope: 'account' });
  });

  it('declares exactly the fields core publishes for each member', () => {
    for (const [kind, fields] of Object.entries(table?.members ?? {})) {
      const schema = EVENT_SCHEMAS[kind as TurnEventKind];
      expect(schema, `core publishes ${kind}, this UI has no member for it`).toBeDefined();
      const declared = Object.keys(schema.entries).filter((key) => key !== 'type');
      expect(declared.sort(), kind).toEqual(Object.keys(fields).sort());
    }
  });

  it('knows every error code core can send', () => {
    expect([...EVENT_ENUMS['ErrorEvent.code']].sort()).toEqual(
      [...(table?.error_codes ?? [])].sort(),
    );
  });
});
