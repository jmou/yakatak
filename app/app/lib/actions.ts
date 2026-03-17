import { invokeCommand } from "@yakatak/operation";

// Actions are user event handlers. They should not directly mutate workspace
// state, but they may return a Command to specify an operation on state.
//
// By convention we define action functions with => notation for easy currying.
// We generally annotate the UserActionFn type, which implies both the ctx
// argument and return types.

export const pickCard = (pileIndex: number, cardIndex: number) => (ctx: ActionContext) => {
  const pile = ctx.store.piles[pileIndex];
  if (!pile) return;
  pile.pickedCardIndex = Math.max(0, Math.min(cardIndex, pile.cards.length - 1));
};

export const pickCardLeft: UserActionFn = (ctx) => {
  pickCard(ctx.store.activePileIndex, ctx.store.activePile.pickedCardIndex - 1)(ctx);
};
export const pickCardRight: UserActionFn = (ctx) => {
  pickCard(ctx.store.activePileIndex, ctx.store.activePile.pickedCardIndex + 1)(ctx);
};
export const pickCardUp: UserActionFn = (ctx) => {
  ctx.store.decrementActivePileIndex();
};
export const pickCardDown: UserActionFn = (ctx) => {
  ctx.store.incrementActivePileIndex();
};
export const pickCardFirst: UserActionFn = (ctx) => {
  pickCard(ctx.store.activePileIndex, 0)(ctx);
};
export const pickCardLast: UserActionFn = (ctx) => {
  pickCard(ctx.store.activePileIndex, ctx.store.activePile.cards.length - 1)(ctx);
};

export const movePickedCardToPile =
  (pileIndex: number): UserActionFn =>
  (ctx) => {
    const pile = ctx.store.piles[pileIndex];
    if (!pile) return;
    const card = ctx.store.pickedCard;
    if (!card) return;

    let cardIndex = pile.cards.length;
    if (pileIndex === ctx.store.activePileIndex) cardIndex--;

    return ["moveCard", ctx.store.currentLocation, [pileIndex, cardIndex]];
  };

export const swapPickedCardLeft: UserActionFn = (ctx) => {
  if (!ctx.store.pickedCard) return;
  const source = ctx.store.currentLocation;
  if (source[1] <= 0) return;
  const target: CardLocation = [source[0], source[1] - 1];
  return ["moveCard", source, target, { followTarget: true }];
};

export const swapPickedCardRight: UserActionFn = (ctx) => {
  if (!ctx.store.pickedCard) return;
  const source = ctx.store.currentLocation;
  if (source[1] + 1 >= ctx.store.activePile.cards.length) return;
  const target: CardLocation = [source[0], source[1] + 1];
  return ["moveCard", source, target, { followTarget: true }];
};

export const swapActivePileUp: UserActionFn = (ctx) => {
  if (ctx.store.activePileIndex <= PILE_START) return;
  return ["movePile", ctx.store.activePileIndex, ctx.store.decrementActivePileIndex()];
};

export const swapActivePileDown: UserActionFn = (ctx) => {
  if (ctx.store.activePileIndex + 1 >= ctx.store.piles.length) return;
  return ["movePile", ctx.store.activePileIndex, ctx.store.incrementActivePileIndex()];
};

export const openPickedCardPage: UserActionFn = (ctx) => {
  if (ctx.store.pickedCard?.url != null) open(ctx.store.pickedCard.url);
};

export const goToChosenPile: UserActionFn = async (ctx) => {
  const options = ctx.store.piles
    .slice(PILE_START)
    .map((pile, i) => `${i + 1}. ${pile.name ?? "(unnamed)"}`);
  const position = await ctx.ask("Piles", options, ctx.store.activePileIndex - PILE_START);
  if (position == null) return;
  ctx.store.activePileIndex = PILE_START + position;
};

export const nameActivePile: UserActionFn = (ctx) => {
  const name = prompt("Pile name", ctx.store.activePile.name);
  if (name == null) return;
  return ["namePile", ctx.store.activePileIndex, name];
};

export const reverseCardsInActivePile: UserActionFn = (ctx) => {
  return ["reverseCardsInPile", ctx.store.activePileIndex];
};

export const loadPileFromChosenDeck: UserActionFn = async (ctx) => {
  const { decks } = await $fetch("/api/decks");
  const deckId = await ctx.ask(
    "Select deck",
    decks.map(({ id }) => `Deck ${id}`),
    0,
    decks.map(({ id }) => id),
  );
  if (deckId == null) return;

  ctx.setStatus("Loading...");
  const revision = await $fetch(`/api/decks/${deckId}/revisions/latest`);
  for (const card of revision.cards) {
    ctx.cacheCard(card);
  }
  ctx.setStatus("Loaded", { transient: true });

  const cardIds = revision.cards.map((card) => card.id);
  return ["setCardsInPile", ctx.store.activePileIndex, cardIds];
};

function restoreLocation(ctx: ActionContext, location: CardLocation) {
  [ctx.store.activePileIndex, ctx.store.activePile.pickedCardIndex] = location;
}

export const applyOpLogReverse: UserActionFn = async (ctx) => {
  const entry = ctx.opLogReverse();
  if (!entry) return;

  invokeCommand(ctx, entry.reverse);
  restoreLocation(ctx, entry.location);
};

export const applyOpLogForward: UserActionFn = async (ctx) => {
  const entry = ctx.opLogForward();
  if (!entry) return;

  restoreLocation(ctx, entry.location);
  invokeCommand(ctx, entry.forward);
};
