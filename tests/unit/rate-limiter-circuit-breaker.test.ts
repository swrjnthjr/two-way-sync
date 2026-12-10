import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CircuitBreaker } from '../../src/integrations/salesforce/circuit-breaker';
import { GlobalRateLimiter } from '../../src/integrations/salesforce/rate-limiter';

describe('GlobalRateLimiter', () => {
  it('never exceeds maxRequestsPerSecond across concurrent callers', async () => {
    const limiter = new GlobalRateLimiter(10);
    const acquiredAt: number[] = [];

    await Promise.all(
      Array.from({ length: 22 }, async () => {
        await limiter.acquire();
        acquiredAt.push(Date.now());
      }),
    );

    assert.equal(acquiredAt.length, 22);
    // Verify no 1000ms sliding window holds more than 10 acquisitions
    for (let i = 0; i < acquiredAt.length; i += 1) {
      const start = acquiredAt[i]!;
      const inWindow = acquiredAt.filter((ts) => ts >= start && ts < start + 980);
      assert.ok(
        inWindow.length <= 10,
        `Expected <= 10 requests in 1s window, saw ${inWindow.length}`,
      );
    }
  });
});

describe('CircuitBreaker', () => {
  it('opens after threshold failures and closes after successful half-open probe', async () => {
    let now = 1_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      resetTimeoutMs: 500,
      now: () => now,
    });

    assert.equal(breaker.getState(), 'CLOSED');
    assert.equal(breaker.canExecute(), true);

    breaker.recordFailure();
    breaker.recordFailure();
    assert.equal(breaker.getState(), 'CLOSED');

    breaker.recordFailure();
    assert.equal(breaker.getState(), 'OPEN');
    assert.equal(breaker.canExecute(), false);

    now += 600;
    assert.equal(breaker.canExecute(), true);
    assert.equal(breaker.getState(), 'HALF_OPEN');
    // Only one probe allowed while HALF_OPEN
    assert.equal(breaker.canExecute(), false);

    breaker.recordSuccess();
    assert.equal(breaker.getState(), 'CLOSED');
    assert.equal(breaker.canExecute(), true);
  });

  it('re-opens if half-open probe fails', () => {
    let now = 1_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 500,
      now: () => now,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    assert.equal(breaker.getState(), 'OPEN');

    now += 600;
    assert.equal(breaker.canExecute(), true);
    assert.equal(breaker.getState(), 'HALF_OPEN');

    breaker.recordFailure();
    assert.equal(breaker.getState(), 'OPEN');
    assert.equal(breaker.canExecute(), false);
  });
});
