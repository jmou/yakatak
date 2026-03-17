export type { CardLocation } from "@yakatak/operation";

export interface Card extends CardData {
  readonly id: number;
  readonly url: string | null;
  readonly title: string | null;
  readonly numTiles: number;
  // Unlike id, key will be unique if there are multiple instances of this Card.
  // It is regenerated whenever a Card is instantiated.
  readonly key: number;
  scrollY?: number;
}

export interface Pile extends PileData {
  cards: Card[];
}

export const PILE_DISCARD = 0;
export const PILE_START = 1;

function newPile(): Pile {
  return { name: "", cards: [], pickedCardIndex: 0 };
}

export const useCardsStore = defineStore("cards", () => {
  const piles = ref([newPile(), newPile()]);
  const activePileIndex = ref(PILE_START);

  const activePile = computed(() => checked(piles.value[activePileIndex.value]));
  const pickedCard = computed(() => activePile.value.cards[activePile.value.pickedCardIndex]);
  const currentLocation = computed<CardLocation>(() => [
    activePileIndex.value,
    activePile.value.pickedCardIndex,
  ]);

  function insertPile(pileIndex: number) {
    piles.value.splice(pileIndex, 0, newPile());
  }

  function decrementActivePileIndex() {
    if (activePileIndex.value > PILE_START) activePileIndex.value--;
    return activePileIndex.value;
  }

  function incrementActivePileIndex() {
    if (activePileIndex.value + 1 < piles.value.length) activePileIndex.value++;
    return activePileIndex.value;
  }

  return {
    // state
    piles,
    activePileIndex,

    // getters
    activePile,
    pickedCard,
    currentLocation,

    // actions
    insertPile,
    decrementActivePileIndex,
    incrementActivePileIndex,
  };
});
