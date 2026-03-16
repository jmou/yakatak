import type { Command } from "./operations";
import { xformMany } from "./transformation";
import { assert } from "./utils";

type OperationMessage = {
  type: "operation";
  commands: Command[];
  seq: number;
};

type AckMessage = {
  type: "ack";
  seq: number;
};

type ErrorMessage = {
  type: "error";
  message: string;
};

type ServerMessage = OperationMessage | AckMessage | ErrorMessage;

// Clients connect to workspaces by WebSocket, as implemented by @yakatak/app
// for /api/workspaces/[id]/ws.
// TODO expose whether there are outstanding requests
export class WebSocketOTClient {
  // Ready for pollServerOperations() to be called.
  onPollReady?: () => void;

  private ws: WebSocket | null = null;
  private error: string | null = null;
  private url: string;
  private clientId: string;
  private reconnectAttempt = 0;

  // Unpolled server operations.
  private server: Command[] = [];

  // The last known committed sequence number.
  private seq: number;
  // Local operations that have not yet been acked.
  private local: Command[];
  // Number of local operations that have already been sent; we use the
  // approach of Google Wave and only have one outstanding request at a time.
  private numSent;

  constructor(
    url: string,
    clientId: string,
    { seq, local, numSent } = { seq: -1, local: [] as Command[], numSent: 0 },
  ) {
    this.url = url;
    this.clientId = clientId;
    this.seq = seq;
    this.local = local;
    this.numSent = numSent;
  }

  connect() {
    assert(!this.ws);
    const url = `${this.url}?client=${this.clientId}&fromSeq=${this.seq + 1}`;
    const ws = new WebSocket(url);
    ws.onopen = () => {
      this.ws = ws;
      this.reconnectAttempt = 0;
      this.maybeSend();
    };
    ws.onmessage = (e) => this.onMessage(e);
    // WebSocket errors are generally unhelpful, in part due to security
    // restrictions. Mostly ignore and rely on the close code.
    ws.onerror = (e) => console.warn("WebSocket error");
    ws.onclose = (e) => this.scheduleReconnect(e);
  }

  private exponentialBackoff() {
    const base = Math.min(500 * 2 ** this.reconnectAttempt++, 30_000);
    const jitter = Math.random() + 0.5;
    return Math.round(base * jitter);
  }

  private scheduleReconnect(e: CloseEvent) {
    this.ws = null;
    // Normal and abnormal closure codes.
    if (e.code === 1000 || e.code === 1006) {
      if (this.error == null) {
        const delay = this.exponentialBackoff();
        console.log(`Reconnecting WebSocket in ${delay}ms`);
        setTimeout(() => this.connect(), delay);
      }
    } else {
      this.setError(`WebSocket close code: ${e.code}`);
    }
  }

  pollServerOperations(): Command[] {
    if (this.error !== null) throw new Error(this.error);
    return this.server.splice(0, this.server.length);
  }

  sendLocalOperations(...commands: Command[]) {
    if (commands.length === 0) return;
    [commands, this.server] = xformMany(commands, this.server);
    this.local.push(...commands);
    this.maybeSend();
  }

  private onMessage(event: MessageEvent) {
    const data = JSON.parse(event.data) as ServerMessage;
    if (data.type === "operation") {
      let server = data.commands;
      [this.local, server] = xformMany(this.local, server);
      this.seq = data.seq;
      this.server.push(...server);
      this.maybeSend();
      if (server.length > 0) this.onPollReady?.();
    } else if (data.type === "ack") {
      this.local.splice(0, this.numSent);
      this.numSent = 0;
      this.seq = data.seq;
      this.maybeSend();
    } else if (data.type === "error") {
      this.setError(data.message);
    } else {
      const _unreachable: never = data;
    }
  }

  private maybeSend() {
    if (!this.ws || this.seq < 0 || this.numSent > 0 || this.local.length === 0) return;

    this.numSent = this.local.length;
    this.ws.send(
      JSON.stringify({
        type: "operation",
        commands: this.local,
        fromSeq: this.seq,
      }),
    );
  }

  private setError(msg: string) {
    if (this.error == null) {
      this.error = msg;
      this.onPollReady?.();
    }
  }
}
