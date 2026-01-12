export type MaybePromise<T> = T | Promise<T>;

export interface CardData {
  readonly id: number;
  readonly url: string | null;
  readonly title: string | null;
  readonly numTiles: number;
}

interface PileData {
  name: string;
  cards: CardData[];
  pickedCardIndex: number;
  deckId?: number;
  revisionId?: number;
}
