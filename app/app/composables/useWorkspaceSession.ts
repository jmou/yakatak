import { WorkspaceSession } from "@yakatak/operation";

export function useWorkspaceSession(workspaceId: number) {
  const session = new WorkspaceSession();
  const initialOperations = shallowRef<Command[]>();
  const pending = shallowRef(true);
  const error = shallowRef<Error>();

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${protocol}//${location.host}/api/workspaces/${workspaceId}/ws`;

  session
    .init(url)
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
  };
}
