import { ApiError, friendlyError } from "@/modules/ui/ui/ui";

export function calendarError(error: Error | undefined) {
  return error instanceof ApiError && error.message ? error.message : friendlyError(error instanceof TypeError ? error : undefined);
}

// Keep the HTTP status for retry decisions. Other failures may contain private details.
export function calendarLoadError(error: Error) {
  return error instanceof ApiError || error instanceof TypeError ? error : new Error(calendarError(error));
}
