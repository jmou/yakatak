import type { OperationContext, OpLogEntry } from "@yakatak/operation";

type MaybePromise<T> = T | Promise<T>;

declare global {
  interface ActionContext extends OperationContext {
    store: ReturnType<typeof useCardsStore>;

    cacheCard(card: CardData): void;

    setStatus: (msg: string, options?: { transient?: boolean }) => void;

    // Ask for a choice, as through ChooserDialog.
    ask: {
      (title: string, labels: string[], defaultIndex?: number): Promise<number | null>;
      <T>(title: string, labels: string[], defaultIndex: number, values: T[]): Promise<T | null>;
    };

    opLogReverse: () => OpLogEntry | null;
    opLogForward: () => OpLogEntry | null;
    sendOperation: (command: Command) => void;
  }

  type UserActionFn = (ctx: ActionContext) => MaybePromise<Command | void>;
}
