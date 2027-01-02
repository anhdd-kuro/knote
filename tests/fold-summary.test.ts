// The browsers draw the triangle of a <summary> differently, and Safari none
// once the row is a flex box (#2060): every folded part has the one arrow of
// .fold-summary (app/globals.css), or a sign of its own from the list below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const OWN_SIGN = {
  "settings/ui/user/notifications.tsx": "a caret before the notification kinds",
  "study/ui/public-study.tsx": "a flashcard's turn button",
  "publishing/ui/publication-domain.tsx": "a caret at the row's end",
  "scheduling/ui/meeting-dialog.tsx": "a caret at the row's end",
  "settings/ui/admin/monitoring-errors.tsx": "a row of the error list, opened as a whole",
  "settings/ui/admin/monitoring-restarts.tsx": "a row of the restart list, opened as a whole",
  "settings/ui/admin/users.tsx": "a caret at the row's end",
  "admin/ui/whats-new.tsx": "a caret at the row's end",
};

test("every folded part shows the shared arrow", () => {
  const root = join(process.cwd(), "modules");
  const plain = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .filter((file) => (readFileSync(join(root, file), "utf8").match(/<summary\b[^>]*>/g) ?? []).some((tag) => !tag.includes("fold-summary")));
  assert.deepEqual(plain.sort(), Object.keys(OWN_SIGN).sort());
});
