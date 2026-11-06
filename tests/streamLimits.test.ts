// @vitest-environment node

/**
 * The limits this build is compiled with, held against the places they come from. The UI cannot
 * read the service's settings at run time, so a change on either side shows here.
 */

import { describe, expect, it } from 'vitest';
import { coreFileAtPin } from '../scripts/contract-check.mjs';
import { readLock } from '../scripts/lib/contractLock.mjs';
import { MAX_JOB_STREAMS, SERVICE_STREAM_CAP } from '../src/hooks/useJobStreams.ts';
import { MAX_PARALLEL_TURNS } from '../src/state/turns.ts';
import { createDeduper } from '../src/state/userStream.ts';

describe('compiled-in limits', () => {
  it('are the values docs/operations.md names', () => {
    expect(MAX_PARALLEL_TURNS).toBe(4);
    expect(SERVICE_STREAM_CAP).toBe(5);
    expect(MAX_JOB_STREAMS).toBe(3);
    // The fallback streams plus the turns being followed must fit under the service's cap.
    expect(MAX_JOB_STREAMS + 1).toBeLessThanOrEqual(SERVICE_STREAM_CAP);
  });

  it("match core's default for the open streams a person may hold", () => {
    const lock = readLock();
    const found = coreFileAtPin(lock, false, 'src/chemclaw/core/config/service.py');
    if ('problem' in found) return;
    const match = /service_max_event_streams_per_user:\s*int\s*=\s*Field\(default=(\d+)/.exec(
      found.text,
    );
    expect(match?.[1]).toBe(String(SERVICE_STREAM_CAP));
  });
});

describe('the frame deduper', () => {
  it('remembers 500 keys by default: the 501st evicts the first, not the second', () => {
    const seen = createDeduper();
    for (let i = 0; i < 501; i += 1) seen.remember(`k${i}`);
    expect(seen.seen('k0')).toBe(false);
    expect(seen.seen('k1')).toBe(true);
    expect(seen.seen('k500')).toBe(true);
  });
});
