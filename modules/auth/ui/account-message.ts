import { api, ApiError } from "@/modules/ui/ui/ui";
import { authMessage, authRefusal } from "./auth-action";

export function accountMessage(cause: unknown) {
  if (!(cause instanceof ApiError) || cause.transient) return authMessage(cause);
  return authRefusal(cause.status, cause.message, cause.data);
}

export async function readAccount<T>(url: string) {
  try {
    return await api<T>(url);
  } catch (cause) {
    const message = accountMessage(cause);
    if (cause instanceof ApiError) throw new ApiError(message, cause.status, cause.transient);
    throw new Error(message);
  }
}
