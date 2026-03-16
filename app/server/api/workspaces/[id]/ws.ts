import { xformMany, type Command } from "@yakatak/operation";

// TODO refactor to operation package
interface ClientMessage {
  type: "operation";
  commands: Command[];
  fromSeq: number;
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
      peer.send(JSON.stringify({ type: "error", message: "Invalid workspace ID" }));
      peer.close();
      return;
    }

    const clientId = parsed.searchParams.get("client");
    if (clientId === null) {
      peer.send(JSON.stringify({ type: "error", message: "Missing client id" }));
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

    const server = db.getWorkspaceOperations(workspaceId, clientId, fromSeq);
    if (server.seq < 0) {
      peer.send(JSON.stringify({ type: "error", message: "Uninitialized workspace" }));
      peer.close();
      return;
    }
    const { commands, seq } = server;

    // If we have an operation from this client that it does not know about,
    // it must have lost our ack (since it has at most one unacked operation).
    if (server.clientIsPresent) {
      // TODO implement recovery
      peer.send(JSON.stringify({ type: "error", message: "Cannot recover from lost ACK" }));
      peer.close();
      return;
    }

    // TODO skip if there are no initial operations, like on clean reconnect?
    peer.send(JSON.stringify({ type: "operation", commands, seq }));
  },

  async message(peer, message) {
    const config = useRuntimeConfig();
    const db = await getDb(config.dbPath);
    const clientId = peer.context.clientId as string;
    const workspaceId = peer.context.workspaceId as number;

    let data: ClientMessage;
    try {
      data = JSON.parse(message.text()) as typeof data;
    } catch {
      peer.send(JSON.stringify({ type: "error", message: "Invalid JSON" }));
      peer.close();
      return;
    }

    if (data.type === "operation") {
      let { commands, fromSeq } = data;
      let seq: number | null = null;
      do {
        // Resequence client commands over any concurrent server commands.
        const server = db.getWorkspaceOperations(workspaceId, clientId, fromSeq + 1);
        if (server) {
          if (server.clientIsPresent) {
            peer.send(
              JSON.stringify({
                type: "error",
                message: "Refusing client with concurrent operations",
              }),
            );
            peer.close();
            return;
          }
          commands = xformMany(commands, server.commands)[0];
          fromSeq = server.seq;
        }
        // Try to persist client commands. This may return null if the
        // workspace is concurrently modified.
        seq = db.appendWorkspaceOperations(workspaceId, clientId, fromSeq, commands);
      } while (seq == null); // repeat until successful

      peer.send(JSON.stringify({ type: "ack", seq }));
      // Broadcast transformed client commands to workspace peers.
      peer.publish(
        `workspace:${workspaceId}`,
        JSON.stringify({ type: "operation", commands, seq }),
      );
    } else {
      peer.send(JSON.stringify({ type: "error", message: "Unknown message type" }));
      peer.close();
    }
  },
});
