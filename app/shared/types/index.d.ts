export type { Command, PileData } from "@yakatak/operation";

export interface CardData {
  readonly id: number;
  readonly url: string | null;
  readonly title: string | null;
  readonly numTiles: number;
}
