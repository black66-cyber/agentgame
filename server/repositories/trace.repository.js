export class TraceRepository {
  constructor(repo) {
    this.repo = repo;
  }

  tracesForExecution(executionId) {
    return this.repo.allBy("traces", "execution_id", executionId).sort((a, b) => a.step_index - b.step_index);
  }

  saveTrace(trace) {
    return this.repo.upsert("traces", trace);
  }
}

