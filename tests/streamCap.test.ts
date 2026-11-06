/**
 * A 429 that is the open-stream cap is not a spent budget: it must never lock a composer or fail
 * a turn.
 */

import { describe, expect, it } from 'vitest';
import { errorFromStatus } from '../src/api/errors.ts';

describe('a 429 on an event stream', () => {
  it('is the stream cap when the service marks it, and not a budget', () => {
    const err = errorFromStatus(429, 'too many streams', null, undefined, undefined, null, '1');
    expect(err.kind).toBe('stream_cap');
    expect(err.retryable).toBe(false);
  });

  it('is still a spent budget without the mark, and a rate limit with a Retry-After', () => {
    expect(errorFromStatus(429, 'spent', null, undefined, undefined, 'account', null).kind).toBe(
      'budget_exhausted',
    );
    expect(errorFromStatus(429, 'slow', '3').kind).toBe('rate_limited');
  });
});
