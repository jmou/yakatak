import { WorkspaceSession } from "~/lib/session";

export function useWorkspaceSession(workspaceId: number) {
  const session = new WorkspaceSession(workspaceId);
  const initialOperations = shallowRef<Command[]>();
  const pending = shallowRef(true);
  const error = shallowRef<Error>();

  session
    .init()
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
      revisions: PileRevision[],
      options?: { persist: boolean },
    ) => session.pushOperation(forward, reverse, location, revisions, options),
    opLogReverse: () => session.opLogReverse(),
    opLogForward: () => session.opLogForward(),
  };
}
