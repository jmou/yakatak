export default defineWebSocketHandler({
  async open(peer) {
    const config = useRuntimeConfig();
    const db = await getDb(config.dbPath);

    // h3 v2.0.1 should directly support getRouterParam.
    // See https://github.com/h3js/h3/pull/1242
    const url = peer.request?.url ?? "";
    const workspaceId = parseInt(url.split("/").at(-2) ?? "", 10);
    if (isNaN(workspaceId)) {
      peer.send(JSON.stringify({ type: "error", message: "Invalid workspace ID" }));
      peer.close();
      return;
    }

    let session: { id: number; operations: Command[] };
    try {
      session = db.createSession(workspaceId);
    } catch (e) {
      peer.send(JSON.stringify({ type: "error", message: "Failed to create session" }));
      console.error(e);
      peer.close();
      return;
    }

    peer.context.sessionId = session.id;
    peer.send(JSON.stringify({ type: "init", operations: session.operations }));
  },

  async message(peer, message) {
    const config = useRuntimeConfig();
    const db = await getDb(config.dbPath);
    const sessionId = peer.context.sessionId as number;

    let data: { type: "operation"; command: Command } | { type: "rewind"; rewind: number };
    try {
      data = JSON.parse(message.text()) as typeof data;
    } catch {
      peer.send(JSON.stringify({ type: "error", message: "Invalid JSON" }));
      peer.close();
      return;
    }

    if (data.type === "operation") {
      const result = db.appendSessionOperation(sessionId, data.command);
      if (result === undefined) {
        peer.send(JSON.stringify({ type: "error", message: "Session not found" }));
        peer.close();
      } else {
        peer.send(JSON.stringify({ type: "ok" }));
      }
    } else if (data.type === "rewind") {
      db.setSessionRewind(sessionId, data.rewind);
      peer.send(JSON.stringify({ type: "ok" }));
    } else {
      peer.send(JSON.stringify({ type: "error", message: "Unknown message type" }));
      peer.close();
    }
  },
});
