// The operation (or undo) log stores pairs of Commands that built up the
// current state or can be reversed in sequence to revert to a previous state.
export interface OpLogEntry {
  forward: Command;
  reverse: Command;
  location: CardLocation;
  revisions?: PileRevision[];
}

export class WorkspaceSession {
  private workspaceId: number;
  private sessionId: number | undefined;
  private opLog: OpLogEntry[] = [];
  private opLogIndex = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(workspaceId: number) {
    this.workspaceId = workspaceId;
  }

  private enqueue(fn: () => Promise<void>) {
    this.queue = this.queue.then(fn);
  }

  // TODO this does not use $fetch and is not type checked with the server API
  private async fetchJSON(url: string, data: unknown, method: string = "POST"): Promise<any> {
    const headers = { "Content-Type": "application/json" };
    const body = JSON.stringify(data);
    const response = await fetch(url, { method, headers, body });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    return await response.json();
  }

  async init(): Promise<Command[]> {
    const data = await this.fetchJSON("/api/sessions", { workspaceId: this.workspaceId });
    this.sessionId = data.id;
    return data.operations;
  }

  pushOperation(
    forward: Command,
    reverse: Command,
    location: CardLocation,
    revisions: PileRevision[],
    { persist } = { persist: true },
  ) {
    this.opLog.splice(this.opLogIndex);

    const entry: OpLogEntry = { forward, reverse, location };
    if (revisions.length > 0) entry.revisions = revisions;
    this.opLog[this.opLogIndex++] = entry;

    if (persist) {
      this.enqueue(() =>
        this.fetchJSON(`/api/sessions/${this.sessionId}/operations`, { command: forward }),
      );
    }
  }

  private setRewind() {
    const rewind = this.opLog.length - this.opLogIndex;
    this.enqueue(() => this.fetchJSON(`/api/sessions/${this.sessionId}/rewind`, { rewind }, "PUT"));
  }

  opLogReverse() {
    const entry = this.opLog[this.opLogIndex - 1];
    if (!entry) return null;
    this.opLogIndex--;
    this.setRewind();
    return entry;
  }

  opLogForward() {
    const entry = this.opLog[this.opLogIndex];
    if (!entry) return null;
    this.opLogIndex++;
    this.setRewind();
    return entry;
  }
}
