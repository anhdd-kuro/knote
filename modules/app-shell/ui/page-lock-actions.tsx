"use client";
// What the page menus of the top bar and the sidebar (page-context-menu.tsx)
// share about a page's lock and its protection password.
import type { Bootstrap, Page, Space } from "@/modules/shared/types";
import type { PageDataState } from "./shell-data/use-page-data";
import type { useT } from "@/modules/i18n/ui/i18n";
import { api, ApiError } from "@/modules/ui/ui/ui";
import { showToast } from "@/modules/ui/ui/toast";

type T = ReturnType<typeof useT>;

// Beside the entries a read-only page keeps from working (#1934); the
// switch for it is in the same menu.
export const readOnlyHint = (page: Page, t: T) => !!page.locked && <small className="dropdown-hint">{t("Schreibgeschützt", "Read-only")}</small>;

// "Mit Passwort schützen" (#950). Without a protection password in the
// space, whoever may set one gets there from the message.
export function pageProtector({ boot, mutate, notifyError, openProtection, t }: {
  boot: Bootstrap;
  mutate: PageDataState["mutate"];
  notifyError: (cause: unknown) => void;
  // The space's settings, at the protection password.
  openProtection: (space: Space) => void;
  t: T;
}) {
  return async (page: Page) => {
    const failed = (cause: Parameters<typeof notifyError>[0]) => { notifyError(cause); return false; };
    try {
      await mutate({ action: "protection.page", pageId: page.id, protected: !page.protected_at });
    } catch (e) {
      const space = !page.protected_at && e instanceof ApiError && e.status === 409 ? boot.spaces.find((s) => s.id === page.space_id) : undefined;
      if (!space) return failed(e);
      let status: { set: boolean; manage: boolean };
      try {
        status = await api<{ set: boolean; manage: boolean }>("/api/command", { action: "protection.status", spaceId: space.id });
      } catch {
        return failed(e);
      }
      if (!status.manage || status.set) return failed(e);
      showToast({
        text: t("Dieser Bereich hat noch kein Schutzpasswort.", "This space has no protection password yet."),
        tone: "note",
        duration: 12_000,
        action: { label: t("Schutzpasswort festlegen", "Set protection password"), run: () => openProtection(space) },
      });
      return false;
    }
  };
}
