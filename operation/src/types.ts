export interface PileData {
  name: string;
  cards: { id: number }[];
  pickedCardIndex: number;
}

export type CardLocation = readonly [pileIndex: number, cardIndex: number];
