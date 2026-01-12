interface Body {
  rewind: number;
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const db = await getDb(config.dbPath);

  const sessionId = parseInt(getRouterParam(event, "id")!);
  const body = await readBody<Body>(event);

  db.setSessionRewind(sessionId, body.rewind);

  return { ok: true };
});
