// The settings form of a block extension (modules/marketplace/ui/plugin-settings.tsx):
// an emptied number field (null, or text as it was typed) is not set, so the
// extension's own default counts (modules/shared/plugin-protocol.ts).
import { z } from "zod";
const draftNumber = z.string().nullable();
type Schema = Record<string, { type: "string" | "number" | "boolean" }>;
export function settingsToSave(schema: Schema, draft: Record<string, unknown>) {
  const out = { ...draft };
  for (const [key, { type }] of Object.entries(schema)) {
    if (type !== "number" || !draftNumber.safeParse(out[key]).success) continue;
    const text = String(out[key] ?? "").trim();
    if (text) out[key] = Number(text);
    else delete out[key];
  }
  return out;
}
