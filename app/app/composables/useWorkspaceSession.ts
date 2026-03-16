import type { Command } from "@yakatak/operation";
import { WorkspaceSession } from "~/lib/session";

// TODO rework protocol for receiving card data
async function cacheCards(commands: Command[], cardCache: Map<number, CardData>) {
  let cardIds = commands.flatMap((cmd) => (cmd[0] === "spliceCards" ? cmd[4] : []));
  cardIds = [...new Set(cardIds)].filter((id) => !cardCache.has(id));
  const { cards } = await $fetch(`/api/getCards`, { method: "POST", body: { cardIds } });
  for (const card of cards) {
    cardCache.set(card.id, card);
  }
  return commands;
}

export function useWorkspaceSession(
  workspaceId: number,
  cardCache: Map<number, CardData>,
  applyOp: (cmd: Command) => void,
) {
  const session = new WorkspaceSession(async (commands: Command[]) => {
    await cacheCards(commands, cardCache);
    for (const cmd of commands) applyOp(cmd);
  });
  const initialOperations = shallowRef<Command[]>();
  const pending = shallowRef(true);
  const error = shallowRef<Error>();

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${protocol}//${location.host}/api/workspaces/${workspaceId}/ws`;

  session
    .init(url)
    .then((ops) => cacheCards(ops, cardCache))
    .then((ops) => (initialOperations.value = ops))
    .catch((e) => (error.value = e))
    .finally(() => (pending.value = false));

  return {
    initialOperations,
    pending,
    error,
    pushOperation: (
      forward: Command,
      reverse: Command,
      location: CardLocation,
      options?: { persist: boolean },
    ) => session.pushOperation(forward, reverse, location, options),
    opLogReverse: () => session.opLogReverse(),
    opLogForward: () => session.opLogForward(),
    sendOperation: (command: Command) => session.sendOperation(command),
  };
}
