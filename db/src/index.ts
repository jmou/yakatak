import Database from "better-sqlite3";
import fs from "node:fs/promises";
import path from "node:path";

export interface PageSource {
  type: "page";
  url: string;
}

export interface ZulipSource {
  type: "zulip";
  url: string;
}

export type Source = PageSource | ZulipSource;

export interface CollectJob {
  id: number;
  domain: string;
  source: Source;
}

export interface PostprocessJob {
  id: number;
  detailId: number;
  detailImagePath: string;
}

interface Card {
  id: number;
  url: string | null;
  title: string | null;
  numTiles: number;
}

interface File {
  path: string;
}

// We can't use the actual Command type because it is defined in the app.
type UnknownCommand = unknown;

export async function ensureDatabaseSchema(db: Database.Database): Promise<void> {
  // Heuristic if database is initialized by looking for card table.
  const tableExists = db
    .prepare<
      [],
      { count: number }
    >("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='card'")
    .get();
  if (tableExists!.count > 0) return;

  const schemaPath = path.join(import.meta.dirname, "schema.sql");
  const schema = await fs.readFile(schemaPath, "utf-8");
  db.exec(schema);

  console.log("Initialized database schema");
}

export class YakatakDb {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("foreign_keys = ON");
  }

  async init() {
    return ensureDatabaseSchema(this.db);
  }

  close() {
    this.db.close();
  }

  enqueueCard(url: string): number {
    const selectStmt = this.db.prepare<[string], { id: number }>(`
      SELECT id FROM card WHERE key = jsonb(?)
    `);

    const insertCardStmt = this.db.prepare<[string, string], { id: number }>(`
      INSERT INTO card (key, url)
      VALUES (jsonb(?), ?)
      RETURNING id
    `);

    const insertCollectJobStmt = this.db.prepare<[string, string], void>(`
      INSERT INTO collect_job (source, domain)
      VALUES (jsonb(?), ?)
    `);

    const key = JSON.stringify({ type: "page", url } satisfies Source);
    const domain = new URL(url).hostname;

    const transaction = this.db.transaction(() => {
      const existingCard = selectStmt.get(key);
      if (existingCard) return existingCard.id;

      const card = insertCardStmt.get(key, url)!;
      insertCollectJobStmt.run(key, domain);
      return card.id;
    });

    return transaction();
  }

  expireDomainTokens(): void {
    const stmt = this.db.prepare<[], void>(`
      DELETE FROM domain_token_lease
      WHERE leased_until <= datetime('now')
    `);
    stmt.run();
  }

  existsUnclaimedCollectJob(): boolean {
    const stmt = this.db.prepare<[], { 1: number }>(`
      SELECT 1
      FROM collect_job
      WHERE claimed_at IS NULL
      LIMIT 1
    `);
    const row = stmt.get();
    return row != null;
  }

  claimCollectJob(
    claimedBy: string,
    tokensPerDomain: number,
    leaseDurationSec: number,
  ): CollectJob | undefined {
    const claimStmt = this.db.prepare<
      [string, number],
      { id: number; source: string; domain: string; url: string | null }
    >(`
      WITH used_tokens AS (
        SELECT domain, COUNT(*) as count
        FROM domain_token_lease
        GROUP BY domain
      )
      UPDATE collect_job
      SET
        claimed_by = ?,
        claimed_at = datetime('now')
      WHERE id = (
        SELECT candidate.id
        FROM collect_job candidate
        LEFT JOIN used_tokens ON used_tokens.domain = candidate.domain
        WHERE candidate.claimed_at IS NULL
          AND COALESCE(used_tokens.count, 0) < ?
        ORDER BY candidate.created_at ASC
        LIMIT 1
      )
      RETURNING id, json(source) AS source, domain
    `);

    const leaseStmt = this.db.prepare<[string, number], void>(`
      INSERT INTO domain_token_lease (domain, leased_until)
      VALUES (?, datetime('now', '+' || ? || ' seconds'))
    `);

    const transaction = this.db.transaction(() => {
      const row = claimStmt.get(claimedBy, tokensPerDomain);
      if (!row) return undefined;

      leaseStmt.run(row.domain, leaseDurationSec);

      return { id: row.id, source: JSON.parse(row.source) as Source, domain: row.domain };
    });

    return transaction();
  }

  claimPostprocessJob(claimedBy: string): PostprocessJob | undefined {
    const stmt = this.db.prepare<
      [string],
      { id: number; detail_id: number; detail_image_path: string }
    >(`
      UPDATE postprocess_job
      SET 
        claimed_by = ?,
        claimed_at = datetime('now')
      WHERE id = (
        SELECT id FROM postprocess_job
        WHERE claimed_at IS NULL
        ORDER BY created_at ASC
        LIMIT 1
      )
      RETURNING
        id,
        detail_id,
        (SELECT path FROM file WHERE file.id = (
          SELECT image_file_id FROM detail WHERE detail.id = detail_id
        )) as detail_image_path
    `);

    const row = stmt.get(claimedBy);
    if (!row) return undefined;
    return { id: row.id, detailId: row.detail_id, detailImagePath: row.detail_image_path };
  }

  savePostprocessedFiles(detailId: number, thumbnailPath: string, tilePaths: string[]): void {
    const ensureFile = this.db.prepare<[string], { id: number }>(`
      INSERT INTO file (path)
      VALUES (?)
      ON CONFLICT(path) DO UPDATE SET path = excluded.path
      RETURNING id
    `);

    const upsertThumbnail = this.db.prepare<[number, number], void>(`
      INSERT INTO thumbnail (detail_id, file_id)
      VALUES (?, ?)
      ON CONFLICT(detail_id) DO UPDATE SET file_id = excluded.file_id
    `);

    const upsertTile = this.db.prepare<[number, number, number], void>(`
      INSERT INTO tile (detail_id, tile_index, file_id)
      VALUES (?, ?, ?)
      ON CONFLICT(detail_id, tile_index) DO UPDATE SET file_id = excluded.file_id
    `);

    const transaction = this.db.transaction(() => {
      const thumbFile = ensureFile.get(thumbnailPath)!;
      upsertThumbnail.run(detailId, thumbFile.id);

      for (let i = 0; i < tilePaths.length; i++) {
        const tileFile = ensureFile.get(tilePaths[i]!)!;
        upsertTile.run(detailId, i, tileFile.id);
      }
    });

    transaction();
  }

  deletePostprocessJob(postprocessJobId: number): void {
    const stmt = this.db.prepare<[number], void>(`
      DELETE FROM postprocess_job WHERE id = ?
    `);
    stmt.run(postprocessJobId);
  }

  saveDetail(
    cardKey: {},
    url: string | null,
    title: string | null,
    detailImagePath: string,
    metadata: {},
  ): { id: number; cardId: number } {
    const upsertCard = this.db.prepare<[string, string | null], { id: number }>(`
       INSERT INTO card (key, url)
       VALUES (jsonb(?), ?)
       ON CONFLICT(key) DO UPDATE SET url = excluded.url
       RETURNING id
     `);

    const ensureFile = this.db.prepare<[string], { id: number }>(`
      INSERT INTO file (path)
      VALUES (?)
      ON CONFLICT(path) DO UPDATE SET path = excluded.path
      RETURNING id
    `);

    const createDetail = this.db.prepare<
      [number, number, string | null, string],
      { id: number; card_id: number }
    >(`
      INSERT INTO detail (card_id, image_file_id, title, metadata)
      VALUES (?, ?, ?, jsonb(?))
      RETURNING id, card_id
    `);

    const createPostprocessJob = this.db.prepare<[number], void>(`
      INSERT INTO postprocess_job (detail_id)
      VALUES (?)
    `);

    const transaction = this.db.transaction(() => {
      const card = upsertCard.get(JSON.stringify(cardKey), url)!;

      const detailImageFile = ensureFile.get(detailImagePath)!;

      const detail = createDetail.get(
        card.id,
        detailImageFile.id,
        title,
        JSON.stringify(metadata),
      )!;

      createPostprocessJob.run(detail.id);

      return { id: detail.id, cardId: detail.card_id };
    });

    return transaction();
  }

  saveCrawl(url: string, harPath: string, metadata: {}): number {
    const ensureFile = this.db.prepare<[string], { id: number }>(`
      INSERT INTO file (path)
      VALUES (?)
      ON CONFLICT(path) DO UPDATE SET path = excluded.path
      RETURNING id
    `);

    const createCrawl = this.db.prepare<[string, number, string], { id: number }>(`
      INSERT INTO crawl (url, har_file_id, metadata)
      VALUES (?, ?, jsonb(?))
      RETURNING id
    `);

    const harFile = ensureFile.get(harPath)!;
    const crawl = createCrawl.get(url, harFile.id, JSON.stringify(metadata))!;
    return crawl.id;
  }

  deleteCollectJob(collectJobId: number): void {
    const stmt = this.db.prepare<[number], void>(`
      DELETE FROM collect_job WHERE id = ?
    `);
    stmt.run(collectJobId);
  }

  listDecks() {
    const stmt = this.db.prepare<[], { id: number }>(`
      SELECT id FROM deck
    `);
    return stmt.all();
  }

  createDeck() {
    const stmt = this.db.prepare<[], { id: number }>(`
      INSERT INTO deck DEFAULT VALUES
      RETURNING id
    `);
    return stmt.get()!;
  }

  getRevision(deckId: number, revisionId?: number) {
    const revisionStmt = this.db.prepare<[number, number], { id: number; card_ids: string }>(`
      SELECT revision.id, json(card_set.card_ids) AS card_ids
      FROM deck
      JOIN revision ON deck.id = revision.deck_id
      JOIN card_set ON revision.card_set_id = card_set.id
      WHERE deck.id = ?
      AND revision.id = ?
    `);

    const latestRevisionStmt = this.db.prepare<[number], { id: number; card_ids: string }>(`
      SELECT revision.id, json(card_set.card_ids) AS card_ids
      FROM deck
      LEFT JOIN revision ON deck.id = revision.deck_id
      LEFT JOIN card_set ON revision.card_set_id = card_set.id
      WHERE deck.id = ?
      ORDER BY revision.id DESC
      LIMIT 1
    `);

    const cardStmt = this.db.prepare<[number], Card>(`
      SELECT
        card.id,
        card.url,
        detail.title,
        COUNT(tile.id) AS numTiles
      FROM card
      LEFT JOIN detail ON detail.id = (
        SELECT id FROM detail
        WHERE card_id = card.id
        ORDER BY id DESC
        LIMIT 1
      )
      LEFT JOIN tile ON tile.detail_id = detail.id
      WHERE card.id = ?
      GROUP BY card.id
    `);

    const revision = revisionId
      ? revisionStmt.get(deckId, revisionId)
      : latestRevisionStmt.get(deckId);
    if (!revision) return undefined;

    const cardIds = JSON.parse(revision.card_ids) as number[];
    const cards = cardIds.map((id) => cardStmt.get(id)!);

    return { id: revision.id, cards };
  }

  createRevision(deckId: number, cardIds: number[]) {
    const cardIdsJson = JSON.stringify(cardIds);

    const upsertCardSetStmt = this.db.prepare<[string], { id: number }>(`
      INSERT INTO card_set (card_ids)
      VALUES (jsonb(?))
      ON CONFLICT(card_ids) DO UPDATE SET card_ids = card_ids
      RETURNING id
    `);

    const createRevisionStmt = this.db.prepare<[number, number], { id: number }>(`
      INSERT INTO revision (deck_id, card_set_id)
      VALUES (?, ?)
      RETURNING id
    `);

    const transaction = this.db.transaction(() => {
      const cardSet = upsertCardSetStmt.get(cardIdsJson)!;
      return createRevisionStmt.get(deckId, cardSet.id)!;
    });

    return transaction();
  }

  appendDelta(
    deckId: number,
    revisionId: number,
    position: number,
    oldPosition: number | null,
    cardId: number | null,
  ) {
    // TODO check that revision.deck_id = deckId
    const stmt = this.db.prepare<[number, number, number | null, number | null], void>(`
      INSERT INTO delta (revision_id, position, old_position, card_id)
      VALUES (?, ?, ?, ?)
    `);

    stmt.run(revisionId, position, oldPosition, cardId);
  }

  getDeltas(decks: { deckId: number; revisionId: number }[], sinceDeltaId: number) {
    const stmt = this.db.prepare<
      [string, number],
      {
        id: number;
        deck_id: number;
        revision_id: number;
        position: number;
        old_position: number | null;
        url: string | null;
      }
    >(`
      SELECT
        delta.id,
        deck.id AS deck_id,
        revision.id AS revision_id,
        delta.position,
        delta.old_position,
        card.url
      FROM delta
      JOIN revision ON revision.id = delta.revision_id
      JOIN deck ON deck.id = revision.deck_id
      JOIN json_each(?) j
        ON deck.id = json_extract(j.value, '$.deckId')
        AND revision.id = json_extract(j.value, '$.revisionId')
      LEFT JOIN card ON card.id = delta.card_id
      WHERE delta.id >= ?
      ORDER BY delta.id
      `);

    return stmt.all(JSON.stringify(decks), sinceDeltaId).map((row) => ({
      id: row.id,
      deckId: row.deck_id,
      revisionId: row.revision_id,
      position: row.position,
      oldPosition: row.old_position,
      url: row.url,
    }));
  }

  getThumbnailPath(cardId: number): string | undefined {
    const stmt = this.db.prepare<[number], File>(`
      SELECT file.path
      FROM detail
      JOIN thumbnail ON thumbnail.detail_id = detail.id
      JOIN file ON file.id = thumbnail.file_id
      WHERE detail.card_id = ?
      ORDER BY detail.id DESC
      LIMIT 1
    `);
    return stmt.get(cardId)?.path;
  }

  getTilePath(cardId: number, tileIndex: number): string | undefined {
    const stmt = this.db.prepare<[number, number], File>(`
      SELECT file.path
      FROM detail
      JOIN tile ON tile.detail_id = detail.id
      JOIN file ON file.id = tile.file_id
      WHERE detail.card_id = ? AND tile.tile_index = ?
      ORDER BY detail.id DESC
      LIMIT 1
    `);
    return stmt.get(cardId, tileIndex)?.path;
  }

  // TODO handle missing workspace
  createSession(workspaceId: number): { id: number; operations: UnknownCommand[] } {
    // TODO it is incredibly naive to use the newest session; we should have
    // more sophisticated reconciliation, or at least present divergent
    // sessions to the user.
    const getLatestSession = this.db.prepare<
      [number],
      { operation_id: number | null; rewind: number }
    >(`
      SELECT operation_id, rewind FROM session
      WHERE workspace_id = ?
      ORDER BY created_at DESC
      LIMIT 1
    `);

    const getParentStmt = this.db.prepare<[number], { parent_id: number | null }>(`
      SELECT parent_id FROM operation WHERE id = ?
    `);

    const insertStmt = this.db.prepare<[number, number | null], { id: number }>(`
      INSERT INTO session (workspace_id, operation_id)
      VALUES (?, ?)
      RETURNING id
    `);

    const getOperationsStmt = this.db.prepare<[number], { command: string }>(`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, command
        FROM operation
        WHERE id = ?
        UNION ALL
        SELECT o.id, o.parent_id, o.command
        FROM operation o
        JOIN ancestors a ON o.id = a.parent_id
      )
      SELECT json(command) AS command
      FROM ancestors
      ORDER BY id
    `);

    const transaction = this.db.transaction(() => {
      const latestSession = getLatestSession.get(workspaceId);
      const rewind = latestSession?.rewind ?? 0;
      let operationId = latestSession?.operation_id ?? null;
      for (let i = 0; i < rewind && operationId != null; i++) {
        operationId = getParentStmt.get(operationId)?.parent_id ?? null;
      }

      const operations =
        operationId != null
          ? getOperationsStmt.all(operationId).map((row) => JSON.parse(row.command))
          : [];

      const { id } = insertStmt.get(workspaceId, operationId)!;

      return { id, operations };
    });

    return transaction();
  }

  setSessionRewind(sessionId: number, rewind: number): void {
    const stmt = this.db.prepare<[number, number], void>(`
      UPDATE session SET rewind = ? WHERE id = ?
    `);
    stmt.run(rewind, sessionId);
  }

  // TODO protect from writing a command to an inconsistent session
  appendSessionOperation(sessionId: number, command: UnknownCommand): { id: number } | undefined {
    const getSessionStmt = this.db.prepare<
      [number],
      { operation_id: number | null; rewind: number }
    >(`
      SELECT operation_id, rewind FROM session WHERE id = ?
    `);

    const getParentAtRewindStmt = this.db.prepare<[number, number], { id: number }>(`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, 0 AS depth
        FROM operation
        WHERE id = ?
        UNION ALL
        SELECT o.id, o.parent_id, a.depth + 1
        FROM operation o
        JOIN ancestors a ON o.id = a.parent_id
        WHERE a.depth < ?
      )
      SELECT id FROM ancestors
      ORDER BY depth DESC
      LIMIT 1
    `);

    const createOperationStmt = this.db.prepare<[number | null, string], { id: number }>(`
      INSERT INTO operation (parent_id, command)
      VALUES (?, jsonb(?))
      RETURNING id
    `);

    const updateSessionStmt = this.db.prepare<[number, number], void>(`
      UPDATE session SET operation_id = ?, rewind = 0 WHERE id = ?
    `);

    const transaction = this.db.transaction(() => {
      const session = getSessionStmt.get(sessionId);
      if (!session) return undefined;

      let parentId: number | null = session.operation_id;
      if (session.rewind > 0 && parentId != null) {
        parentId = getParentAtRewindStmt.get(parentId, session.rewind)?.id ?? null;
      }

      const operation = createOperationStmt.get(parentId, JSON.stringify(command))!;
      updateSessionStmt.run(operation.id, sessionId);

      return { id: operation.id };
    });

    return transaction();
  }
}
