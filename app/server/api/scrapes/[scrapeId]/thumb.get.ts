import fs from "node:fs";

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const db = await getDb(config.dbPath);
  const params = getRouterParams(event);
  const cardUid = params.scrapeId!;

  const filePath = await db.getThumbnailPath(cardUid);
  if (!filePath) {
    throw createError({
      statusCode: 404,
      statusMessage: "Thumbnail not found",
    });
  }

  setResponseHeader(event, "Content-Type", "image/png");
  return sendStream(event, fs.createReadStream(filePath));
});
