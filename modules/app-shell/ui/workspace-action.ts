import { reportError } from "@/modules/ui/ui/ui";

export function runWorkspaceAction(action: Promise<unknown>) {
  action.catch((cause) => {
    if (cause instanceof Error && cause.name === "AbortError") return;
    reportError(cause);
  });
}
