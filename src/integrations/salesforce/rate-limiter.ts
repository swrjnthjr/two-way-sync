export class GlobalRateLimiter {
  private readonly maxRequestsPerSecond: number;
  private readonly windowMs = 1000;
  private readonly timestamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();
  private totalAcquired = 0;

  constructor(maxRequestsPerSecond = 100) {
    if (maxRequestsPerSecond < 1) {
      throw new Error('maxRequestsPerSecond must be >= 1');
    }
    this.maxRequestsPerSecond = maxRequestsPerSecond;
  }

  public acquire(): Promise<void> {
    const next = this.queue.then(() => this.waitForSlot());
    this.queue = next.catch(() => undefined);
    return next;
  }

  public getStats(): {
    maxRequestsPerSecond: number;
    currentWindowCount: number;
    totalAcquired: number;
  } {
    const cutoff = Date.now() - this.windowMs;
    while (this.timestamps.length > 0 && (this.timestamps[0] ?? 0) <= cutoff) {
      this.timestamps.shift();
    }
    return {
      maxRequestsPerSecond: this.maxRequestsPerSecond,
      currentWindowCount: this.timestamps.length,
      totalAcquired: this.totalAcquired,
    };
  }

  private async waitForSlot(): Promise<void> {
    while (true) {
      const now = Date.now();
      const cutoff = now - this.windowMs;
      while (this.timestamps.length > 0 && (this.timestamps[0] ?? 0) <= cutoff) {
        this.timestamps.shift();
      }

      if (this.timestamps.length < this.maxRequestsPerSecond) {
        this.timestamps.push(now);
        this.totalAcquired += 1;
        return;
      }

      const oldest = this.timestamps[0] ?? now;
      const waitMs = Math.max(1, oldest + this.windowMs - now + 1);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
