import type { Command } from "@yakatak/operation";
import Database from "better-sqlite3";
import fs from "node:fs/promises";
import path from "node:path";
import { deriveUid, type Source } from "./source.ts";

// TODO clean up export
export { type Source };

export type CollectJob = {
  id: number;
  domain: string;
  request: { type: "page" | "zulip"; url: string };
};

export type PostprocessJob = {
  id: number;
  detailId: number;
  detailImagePath: string;
};

type Card = {
  uid: string;
  url: string | null;
  title: string | null;
  numTiles: number;
};

function decodeUid(uid: Buffer): string {
  return uid.toString("base64url");
}

function encodeUid(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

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

  async enqueueCard(url: string): Promise<number> {
    const selectStmt = this.db.prepare<[string], { id: number }>(`
      SELECT id FROM card WHERE source = jsonb(?)
    `);

    const insertCardStmt = this.db.prepare<[Buffer, string, string], { id: number }>(`
      INSERT INTO card (uid, source, url)
      VALUES (?, jsonb(?), ?)
      RETURNING id
    `);

    const insertCollectJobStmt = this.db.prepare<[string, string], void>(`
      INSERT INTO collect_job (request, domain)
      VALUES (jsonb(?), ?)
    `);

    const { uid, serialized: source } = await deriveUid({ type: "page", url });
    const domain = new URL(url).hostname;

    const transaction = this.db.transaction(() => {
      const existingCard = selectStmt.get(source);
      if (existingCard) return existingCard.id;

      const card = insertCardStmt.get(Buffer.from(uid), source, url)!;
      insertCollectJobStmt.run(source, domain);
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
      { id: number; request: string; domain: string; url: string | null }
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
      RETURNING id, json(request) AS request, domain
    `);

    const leaseStmt = this.db.prepare<[string, number], void>(`
      INSERT INTO domain_token_lease (domain, leased_until)
      VALUES (?, datetime('now', '+' || ? || ' seconds'))
    `);

    const transaction = this.db.transaction(() => {
      const row = claimStmt.get(claimedBy, tokensPerDomain);
      if (!row) return undefined;

      leaseStmt.run(row.domain, leaseDurationSec);

      return { id: row.id, request: JSON.parse(row.request), domain: row.domain };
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

  async saveDetail(
    source: Source,
    url: string | null,
    title: string | null,
    detailImagePath: string,
    metadata: unknown,
  ): Promise<{ id: number; cardId: number }> {
    const upsertCard = this.db.prepare<[Buffer, string, string | null], { id: number }>(`
       INSERT INTO card (uid, source, url)
       VALUES (?, jsonb(?), ?)
       ON CONFLICT(uid) DO UPDATE SET url = excluded.url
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

    const { uid, serialized } = await deriveUid(source);

    const transaction = this.db.transaction(() => {
      const card = upsertCard.get(Buffer.from(uid), serialized, url)!;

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

  getCards(cardUids: string[]): { cards: Card[] } {
    const stmt = this.db.prepare<
      [string],
      { hexUid: string; url: string; title: string; numTiles: number }
    >(`
      SELECT
        uid.value AS hexUid,
        card.url,
        detail.title,
        COUNT(tile.id) AS numTiles
      FROM json_each(?) AS uid
      LEFT JOIN card ON card.uid = unhex(uid.value)
      LEFT JOIN detail ON detail.id = (
        SELECT id FROM detail
        WHERE card_id = card.id
        ORDER BY id DESC
        LIMIT 1
      )
      LEFT JOIN tile ON tile.detail_id = detail.id
      GROUP BY uid.key
      ORDER BY uid.key
    `);

    const hexUids = cardUids.map((uid) => encodeUid(uid).toString("hex"));
    const rows = stmt.all(JSON.stringify(hexUids));
    return {
      cards: rows.map((row) => ({ ...row, uid: decodeUid(Buffer.from(row.hexUid, "hex")) })),
    };
  }

  getRevision(deckId: number, revisionId?: number): { id: number; cards: Card[] } | undefined {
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

    const cardStmt = this.db.prepare<
      [number],
      { uid: Buffer; url: string; title: string; numTiles: number }
    >(`
      SELECT
        card.uid,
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
    const cards = cardIds.map((id) => {
      const row = cardStmt.get(id)!;
      return { ...row, uid: decodeUid(row.uid) };
    });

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

  getThumbnailPath(cardUid: string): string | undefined {
    const stmt = this.db.prepare<[Buffer], { path: string }>(`
      SELECT file.path
      FROM card
      JOIN detail ON detail.card_id = card.id
      JOIN thumbnail ON thumbnail.detail_id = detail.id
      JOIN file ON file.id = thumbnail.file_id
      WHERE card.uid = ?
      ORDER BY detail.id DESC
      LIMIT 1
    `);
    return stmt.get(encodeUid(cardUid))?.path;
  }

  getTilePath(cardUid: string, tileIndex: number): string | undefined {
    const stmt = this.db.prepare<[Buffer, number], { path: string }>(`
      SELECT file.path
      FROM card
      JOIN detail ON detail.card_id = card.id
      JOIN tile ON tile.detail_id = detail.id
      JOIN file ON file.id = tile.file_id
      WHERE card.uid = ? AND tile.tile_index = ?
      ORDER BY detail.id DESC
      LIMIT 1
    `);
    return stmt.get(encodeUid(cardUid), tileIndex)?.path;
  }

  createWorkspace(): { id: number } {
    const createWorkspaceStmt = this.db.prepare<[], { id: number }>(`
      INSERT INTO workspace DEFAULT VALUES
      RETURNING id
    `);

    const insertOperationStmt = this.db.prepare<[number, string], void>(`
      INSERT INTO operation (workspace_id, command)
      VALUES (?, jsonb(?))
    `);

    const transaction = this.db.transaction(() => {
      const workspace = createWorkspaceStmt.get()!;
      // Create the initial operation; it defines the initial seq number.
      // TODO ensure the initial operation cannot be undone
      const command: Command = ["spliceCards", 0, 0, 0, []];
      insertOperationStmt.run(workspace.id, JSON.stringify(command));
      return workspace;
    });

    return transaction();
  }

  getWorkspaceOperations(
    workspaceId: number,
    fromSeq: number,
    excludeClient: string,
  ): { seq: number; commands: Command[]; excludedCount: number } | null {
    const stmt = this.db.prepare<
      [string, number, number],
      { id: number; command: string; is_client: boolean }
    >(`
      SELECT id, json(command) AS command, client = ? AS is_client
      FROM operation
      WHERE workspace_id = ? AND id >= ?
      ORDER BY id
    `);

    const commands: Command[] = [];
    let seq;
    let excludedCount = 0;
    for (const row of stmt.all(excludeClient, workspaceId, fromSeq)) {
      seq = row.id;
      if (row.is_client) {
        excludedCount++;
      } else {
        commands.push(JSON.parse(row.command));
      }
    }

    return seq == null ? null : { seq, commands, excludedCount };
  }

  appendWorkspaceOperations(
    workspaceId: number,
    client: string,
    expectedSeq: number,
    commands: Command[],
  ): number | null {
    const seqStmt = this.db.prepare<[number], { seq: number | null }>(`
      SELECT MAX(id) AS seq FROM operation WHERE workspace_id = ?
    `);

    const insertStmt = this.db.prepare<[number, string, string], { id: number }>(`
      INSERT INTO operation (workspace_id, command, client)
      VALUES (?, jsonb(?), ?)
      RETURNING id
    `);

    const transaction = this.db.transaction(() => {
      // Fail and allow the caller to retry if expectedSeq is out of date.
      let seq = seqStmt.get(workspaceId)?.seq ?? null;
      if (seq !== expectedSeq) return null;

      for (const command of commands) {
        const row = insertStmt.get(workspaceId, JSON.stringify(command), client)!;
        seq = row.id;
      }
      return seq;
    });

    return transaction();
  }
}
