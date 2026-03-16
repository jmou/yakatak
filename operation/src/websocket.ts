import type { Command } from "./operations";
import type { CardLocation } from "./types";
import { checked } from "./utils";

// The operation (or undo) log stores pairs of Commands that built up the
// current state or can be reversed in sequence to revert to a previous state.
export interface OpLogEntry {
  forward: Command;
  reverse: Command;
  location: CardLocation;
}

type SessionRequest = { type: "operation"; command: Command } | { type: "rewind"; rewind: number };

// TODO expose whether there are outstanding requests
// TODO expose errors after init
// TODO handle reconnection

// Clients connect to workspaces by WebSocket, as implemented by @yakatak/app
// for /api/workspaces/[id]/ws.
export class WorkspaceSession {
  private opLog: OpLogEntry[] = [];
  private opLogIndex = 0;
  private ws: WebSocket | undefined;

  async init(url: string): Promise<Command[]> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);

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

  private send(request: SessionRequest) {
    checked(this.ws).send(JSON.stringify(request));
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
