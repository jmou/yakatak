import { xformMany, type ClientMessage, type ServerMessage } from "@yakatak/operation";

function serialize(msg: ServerMessage): string {
  return JSON.stringify(msg);
}

export default defineWebSocketHandler({
  async open(peer) {
    const config = useRuntimeConfig();
    const db = await getDb(config.dbPath);

    // h3 v2.0.1 should directly support getRouterParam.
    // See https://github.com/h3js/h3/pull/1242
    const url = peer.request?.url ?? "";
    const parsed = new URL(url, "http://dummy");
    const workspaceId = parseInt(parsed.pathname.split("/").at(-2) ?? "", 10);
    if (isNaN(workspaceId)) {
      peer.send(serialize({ type: "error", message: "Invalid workspace ID" }));
      peer.close();
      return;
    }

    const clientId = parsed.searchParams.get("client");
    if (clientId === null) {
      peer.send(serialize({ type: "error", message: "Missing client id" }));
      peer.close();
      return;
    }
    peer.context.clientId = clientId;

    const seqParam = parseInt(parsed.searchParams.get("fromSeq") ?? "", 10);
    const fromSeq = isNaN(seqParam) ? 0 : seqParam;

    // There might be a small race where a remote operation will be sent to
    // the peer before init.
    peer.subscribe(`workspace:${workspaceId}`);
    peer.context.workspaceId = workspaceId;

    const server = await db.getWorkspaceOperations(workspaceId, fromSeq, clientId);
    if (server) {
      if (server.excludedCount > 1) {
        peer.send(serialize({ type: "error", message: "Client with multiple operations" }));
        peer.close();
        return;
      }

      // If we have an operation from this client that it does not know about,
      // it must have lost our ack (since it has at most one unacked operation).
      const ack = server.excludedCount === 1 ? true : undefined;

      if (server.commands.length > 0 || ack) {
        peer.send(serialize({ type: "server", ops: server.commands, ack, seq: server.seq }));
      }
    }
    peer.send(serialize({ type: "loaded" }));
  },

  async message(peer, message) {
    const config = useRuntimeConfig();
    const db = await getDb(config.dbPath);
    const clientId = peer.context.clientId as string;
    const workspaceId = peer.context.workspaceId as number;

    const data = JSON.parse(message.text()) as ClientMessage;
    if (data.type === "client") {
      let { ops, fromSeq } = data;
      let seq: number | null = null;
      do {
        // Resequence client ops over any concurrent server ops.
        const server = await db.getWorkspaceOperations(workspaceId, fromSeq + 1, clientId);
        if (server) {
          if (server.excludedCount > 0) {
            peer.send(serialize({ type: "error", message: "Client with multiple operations" }));
            peer.close();
            return;
          }
          ops = xformMany(ops, server.commands)[0];
          fromSeq = server.seq;
        }
        // Try to persist client ops. This may return null if the
        // workspace is concurrently modified.
        seq = await db.appendWorkspaceOperations(workspaceId, clientId, fromSeq, ops);
      } while (seq == null); // repeat until successful

      peer.send(serialize({ type: "server", ack: true, seq }));
      if (ops.length > 0) {
        // Broadcast transformed client ops to workspace peers.
        peer.publish(`workspace:${workspaceId}`, serialize({ type: "server", ops, seq }));
      }
    } else {
      const _unreachable: never = data.type;
      peer.send(serialize({ type: "error", message: "Unknown message type" }));
      peer.close();
    }
  },
});
