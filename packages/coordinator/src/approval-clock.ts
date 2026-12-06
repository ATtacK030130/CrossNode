/** Elapsed execution time excludes waiting for an owner decision. Uses a monotonic clock. */
export class ApprovalAwareClock {
  private last: number | null = null;
  private elapsed = 0;
  sample(now: number, waitingForApproval: boolean, executing = true): number {
    if (this.last !== null && executing && !waitingForApproval)
      this.elapsed += Math.max(0, now - this.last);
    this.last = now;
    return this.elapsed;
  }
}
