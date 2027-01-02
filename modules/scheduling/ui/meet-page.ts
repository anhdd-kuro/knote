// The pages without an account (#953): the invitation's answer
// (invitation-answer.tsx) and the guest link (guest-meeting.tsx). A card on
// the app's surface, centred; on phones the card is the page.
import { tr } from "@/modules/i18n/locale-tag";
import { serverAsk } from "@/modules/platform/server-fetch";
import { cn } from "@/modules/ui/cn";

// A request of these pages to /api/meet: GET without a body, POST with one.
// A refusal throws the server's message with its HTTP status.
export function ask<T extends object>(url: string, body?: { t: string; name?: string; response?: string; votes?: Record<string, string> }, signal?: AbortSignal): Promise<T> {
  return serverAsk<T>(tr, url, body, signal);
}

export const MEET_PUBLIC = cn("flex min-h-dvh flex-col items-center bg-surface px-4 py-12 text-foreground at-sheet:bg-background at-sheet:p-0");
export const MEET_CARD = cn(
  "flex w-[min(35rem,100%)] min-w-0 flex-col gap-5 rounded-[1rem] border border-border bg-background p-7 shadow-raised",
  "at-sheet:grow at-sheet:w-full at-sheet:gap-4 at-sheet:rounded-none at-sheet:[border:0] at-sheet:px-4 at-sheet:pt-[calc(1.25rem+var(--safe-top,0rem))] at-sheet:pb-[calc(1.5rem+var(--safe-bottom,0rem))] at-sheet:shadow-off",
);
export const MEET_TITLE = cn("m-0 text-[1.625rem] leading-[1.2] wrap-anywhere at-sheet:text-[1.375rem]");
