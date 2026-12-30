// Where a capture of the apps, the desktop window and quick capture may
// write. Cut out of modules/mobile/mobile-widget-actions.ts (which re-exports it),
// so that modules/mobile/capture-entries.ts can check an entry's database
// without a file cycle with the widget actions, which load the entries.
import { HttpError } from "@/modules/platform/http-error";
import { ct } from "@/modules/platform/content-locale";
import { pageModule, requireModule } from "@/modules/feature-modules/instance-modules";
import type { Identity } from "@/modules/shared/types";
import { pageAccess } from "./mobile-widgets";

const rank = { viewer: 1, editor: 2, owner: 3 } satisfies Record<string, number>;

// A target the person may add to: readable for writing, not read-only, not
// behind a PIN, not end-to-end encrypted (the server would see plaintext),
// not of a feature switched off for the instance (#386, as command write()).
export async function captureTarget(user: Identity, pageId: string) {
  const access = await pageAccess(user, pageId);
  if (!access) throw new HttpError(404, ct("Seite nicht gefunden.", "Page not found."));
  if (access.encrypted) throw new HttpError(409, ct("Für verschlüsselte Seiten nicht verfügbar.", "Not available for encrypted pages."));
  if (access.locked) throw new HttpError(423, ct("Dieses Journal ist gesperrt.", "This journal is locked."));
  if (rank[access.role] < 2) throw new HttpError(403, ct("Keine Berechtigung für diese Seite.", "No permission for this page."));
  if (access.page.locked) throw new HttpError(409, ct("Diese Seite ist schreibgeschützt.", "This page is read-only."));
  await requireModule(pageModule(access.page));
  if (access.page.kind !== "database" && access.page.kind !== "document")
    throw new HttpError(400, ct("Hierhin kann nicht erfasst werden.", "Cannot capture here."));
  return access;
}
