type Stage = 'handoff' | 'bridge' | 'snapshot' | 'config_read' | 'requirements' | 'permission'
  | 'initialize' | 'thread_start' | 'thread_fork' | 'thread_resume' | 'child_threads' | 'catalog' | 'worker_to_input' | 'native_ack' | 'maintenance';

/** Turn-local durations only. Observing a promise never delays or replaces it. */
export class StartupTiming {
  readonly ms: Partial<Record<Stage, number>> = {};
  readonly failed = new Set<Stage>();
  record(stage: Stage, started: number) {
    this.ms[stage] = (this.ms[stage] ?? 0) + Math.round(performance.now() - started);
  }
  observe(stage: Stage, task: Promise<unknown>) {
    const started = performance.now();
    void task.then(() => this.record(stage, started), () => {
      this.failed.add(stage);
      this.record(stage, started);
    });
  }
}
