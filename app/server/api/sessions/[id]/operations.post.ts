interface Body {
  command: unknown[];
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const db = await getDb(config.dbPath);

  const sessionId = parseInt(getRouterParam(event, "id")!);
  const { command } = await readBody<Body>(event);

  const operation = db.appendSessionOperation(sessionId, command);
  if (!operation) {
    throw createError({ statusCode: 404, message: "Session not found" });
  }

  return { ok: true };
});
