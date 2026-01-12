interface Body {
  workspaceId: number;
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const db = await getDb(config.dbPath);

  const { workspaceId } = await readBody<Body>(event);

  const { id, operations } = db.createSession(workspaceId);

  return { id, operations };
});
