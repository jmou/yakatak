export interface CardData {
  readonly id: number;
  readonly url: string | null;
  readonly title: string | null;
  readonly numTiles: number;
}

export interface PileData {
  name: string;
  cards: CardData[];
  pickedCardIndex: number;
  deckId?: number;
  revisionId?: number;
}

export type CardLocation = readonly [pileIndex: number, cardIndex: number];

export interface PileRevision {
  pileIndex: number;
  revisionId: number;
}
