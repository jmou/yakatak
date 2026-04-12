import { WebSocketOTClient } from "@yakatak/operation";

// The operation (or undo) log stores pairs of Commands that built up the
// current state or can be reversed in sequence to revert to a previous state.
export interface OpLogEntry {
  forward: Command;
  reverse: Command;
  location: CardLocation;
}

// Legacy adapter from WebSocketOTClient.
export class WorkspaceSession {
  private opLog: OpLogEntry[] = [];
  private opLogIndex = 0;
  private client: WebSocketOTClient | undefined;

  private onServerOps: (commands: Command[]) => Promise<void>;
  private serverOpsQueue: Promise<void> = Promise.resolve();

  constructor(onServerOps: (commands: Command[]) => Promise<void>) {
    this.onServerOps = onServerOps;
  }

  async init(url: string): Promise<Command[]> {
    const client = new WebSocketOTClient(url, crypto.randomUUID());

    return new Promise((resolve, reject) => {
      client.onLoaded = () => {
        try {
          const commands = client.pollServerOperations();
          this.client = client;
          client.onPollReady = () => this.handleServerOps();
          resolve(commands);
        } catch (e) {
          reject(e);
        }
      };
      client.connect();
    });
  }

  private handleServerOps() {
    try {
      const commands = this.client!.pollServerOperations();
      if (commands.length > 0) {
        this.serverOpsQueue = this.serverOpsQueue.then(() => this.onServerOps(commands));
      }
    } catch (e) {
      // TODO expose errors after init
    }
  }

  sendOperation(command: Command) {
    checked(this.client).sendLocalOperations(command);
  }

  pushOperation(
    forward: Command,
    reverse: Command,
    location: CardLocation,
    { persist } = { persist: true },
  ) {
    this.opLog.splice(this.opLogIndex);

    const entry: OpLogEntry = { forward, reverse, location };
    this.opLog[this.opLogIndex++] = entry;

    if (persist) this.sendOperation(forward);
  }

  opLogReverse(): OpLogEntry | null {
    const entry = this.opLog[this.opLogIndex - 1];
    if (!entry) return null;
    this.opLogIndex--;
    return entry;
  }

  opLogForward(): OpLogEntry | null {
    const entry = this.opLog[this.opLogIndex];
    if (!entry) return null;
    this.opLogIndex++;
    return entry;
  }
}
