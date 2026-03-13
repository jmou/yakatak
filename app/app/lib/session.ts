// The operation (or undo) log stores pairs of Commands that built up the
// current state or can be reversed in sequence to revert to a previous state.
export interface OpLogEntry {
  forward: Command;
  reverse: Command;
  location: CardLocation;
  revisions?: PileRevision[];
}

type Request = { type: "operation"; command: Command } | { type: "rewind"; rewind: number };

// TODO expose whether there are outstanding requests
// TODO expose errors after init
// TODO handle reconnection
export class WorkspaceSession {
  private workspaceId: number;
  private opLog: OpLogEntry[] = [];
  private opLogIndex = 0;
  private ws: WebSocket | undefined;

  constructor(workspaceId: number) {
    this.workspaceId = workspaceId;
  }

  async init(): Promise<Command[]> {
    return new Promise((resolve, reject) => {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${protocol}//${location.host}/api/workspaces/${this.workspaceId}/ws`,
      );

      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === "init") {
          this.ws = ws;
          resolve(data.operations);
        } else if (data.type === "error") {
          reject(new Error(data.message));
        }
      };

      ws.onerror = () => reject(new Error("WebSocket error"));
      ws.onclose = () => {
        if (!this.ws) reject(new Error("WebSocket closed before init"));
      };
    });
  }

  private send(request: Request) {
    checked(this.ws).send(JSON.stringify(request));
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

    if (persist) this.send({ type: "operation", command: forward });
  }

  private setRewind() {
    const rewind = this.opLog.length - this.opLogIndex;
    this.send({ type: "rewind", rewind });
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
