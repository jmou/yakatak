import type { ColumnType, Generated } from "kysely";

export interface FileTable {
  id: Generated<number>;
  path: string;
}

export interface CardTable {
  id: Generated<number>;
  uid: Buffer;
  source: Buffer;
  url: string | null;
  created_at: ColumnType<string, string | undefined, string>;
}

export interface DetailTable {
  id: Generated<number>;
  card_id: number;
  image_file_id: number;
  title: string | null;
  metadata: Buffer | null;
}

export interface ThumbnailTable {
  id: Generated<number>;
  detail_id: number;
  file_id: number;
}

export interface TileTable {
  id: Generated<number>;
  detail_id: number;
  tile_index: number;
  file_id: number;
}

export interface CrawlTable {
  id: Generated<number>;
  url: string;
  har_file_id: number;
  metadata: Buffer | null;
}

export interface CollectJobTable {
  id: Generated<number>;
  request: Buffer;
  domain: string;
  created_at: ColumnType<string, string | undefined, string>;
  claimed_at: string | null;
  claimed_by: string | null;
}

export interface PostprocessJobTable {
  id: Generated<number>;
  detail_id: number;
  created_at: ColumnType<string, string | undefined, string>;
  claimed_at: string | null;
  claimed_by: string | null;
}

export interface DomainTokenLeaseTable {
  id: Generated<number>;
  domain: string;
  leased_until: string;
}

export interface DeckTable {
  id: Generated<number>;
  created_at: ColumnType<string, string | undefined, string>;
}

export interface CardSetTable {
  id: Generated<number>;
  card_ids: Buffer;
}

export interface RevisionTable {
  id: Generated<number>;
  deck_id: number;
  card_set_id: number;
  created_at: ColumnType<string, string | undefined, string>;
}

export interface WorkspaceTable {
  id: Generated<number>;
  created_at: ColumnType<string, string | undefined, string>;
}

export interface OperationTable {
  id: Generated<number>;
  workspace_id: number;
  command: Buffer;
  client: string | null;
  created_at: ColumnType<string, string | undefined, string>;
}

export interface Database {
  file: FileTable;
  card: CardTable;
  detail: DetailTable;
  thumbnail: ThumbnailTable;
  tile: TileTable;
  crawl: CrawlTable;
  collect_job: CollectJobTable;
  postprocess_job: PostprocessJobTable;
  domain_token_lease: DomainTokenLeaseTable;
  deck: DeckTable;
  card_set: CardSetTable;
  revision: RevisionTable;
  workspace: WorkspaceTable;
  operation: OperationTable;
}
