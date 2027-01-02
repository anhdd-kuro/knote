// A person's own keyboard shortcuts (modules/ui/keymap.ts): stored per user, only
// the actions that differ from the defaults, and beside them whether the
// shortcuts of a single key are switched off (`singleKeys: false`, #2033).
// Sent along with the bootstrap, changed with the command `shortcuts.save`.
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { orm } from "@/modules/platform/orm";
import { usersTable } from "@/modules/platform/db-schema/users";
import { userShortcutsTable } from "@/modules/platform/db-schema/user-shortcuts";
import { HttpError } from "@/modules/platform/http-error";
import { ALL_SHORTCUTS, cleanOverrides, MAX_COMBOS, normalizeFor, type KeymapOverrides } from "@/modules/ui/keymap";
import type { Identity } from "@/modules/shared/types";

export type UserShortcuts = { bindings: KeymapOverrides; singleKeys: boolean };
export async function userShortcuts(user: Pick<Identity, "id">): Promise<UserShortcuts> {
  const [row] = await orm.select({ bindings: userShortcutsTable.bindings }).from(userShortcutsTable).where(eq(userShortcutsTable.user_id, user.id)).limit(1);
  try {
    const stored = JSON.parse(row?.bindings ?? "{}");
    return { bindings: cleanOverrides(stored), singleKeys: stored?.singleKeys !== false };
  } catch {
    return { bindings: {}, singleKeys: true };
  }
}

const combos = z.array(z.string().max(40)).max(MAX_COMBOS);
export const shortcutsInput = z
  .object({
    // The whole set of own shortcuts; {} resets everything to the defaults.
    bindings: z.partialRecord(z.enum(ALL_SHORTCUTS), combos).optional(),
    // Only what changed (#945): per action its combinations, null for its
    // default – merged into the set as it is stored now, so a tab does not
    // write back shortcuts another tab or app changed meanwhile.
    set: z.partialRecord(z.enum(ALL_SHORTCUTS), combos.nullable()).optional(),
    // "Kürzel aus einer Taste": left as it is when missing, also by {}.
    singleKeys: z.boolean().optional(),
  })
  .refine((b) => (b.bindings === undefined ? b.set !== undefined || b.singleKeys !== undefined : b.set === undefined), "Either bindings or set.");

export async function saveShortcuts(user: Identity, b: z.output<typeof shortcutsInput>): Promise<UserShortcuts> {
  // A digit chord (modules/ui/keymap.ts DIGIT_ACTIONS) needs Ctrl, ⌘ or Alt.
  for (const action of ALL_SHORTCUTS)
    if ((b.set ?? b.bindings)?.[action]?.some((c) => !normalizeFor(action, c))) throw new HttpError(400, "Ungültige Eingabe.");
  // Lock the person's row even for a full update, which may omit singleKeys.
  await orm.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, user.id)).for("update");
  const now = await userShortcuts(user);
  const whole: KeymapOverrides = { ...(b.bindings ?? now.bindings) };
  for (const action of ALL_SHORTCUTS) {
    const value = b.set?.[action];
    if (value === null) delete whole[action];
    else if (value) whole[action] = value;
  }
  const bindings = cleanOverrides(whole),
    singleKeys = b.singleKeys ?? now.singleKeys;
  if (singleKeys && !Object.keys(bindings).length) await orm.delete(userShortcutsTable).where(eq(userShortcutsTable.user_id, user.id));
  else
    await orm
      .insert(userShortcutsTable)
      .values({ user_id: user.id, bindings: JSON.stringify(singleKeys ? bindings : { ...bindings, singleKeys }), updated_at: Date.now() })
      .onConflictDoUpdate({ target: userShortcutsTable.user_id, set: { bindings: sql`excluded.bindings`, updated_at: sql`excluded.updated_at` } });
  return { bindings, singleKeys };
}
