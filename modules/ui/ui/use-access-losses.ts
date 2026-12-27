"use client";
import { useState } from "react";
import type { Bootstrap } from "@/modules/shared/types";

export type AccessData = Pick<Bootstrap, "accessVersion"> & {
  user: Pick<Bootstrap["user"], "isAdmin">;
  workspace: Pick<Bootstrap["workspace"], "role" | "guest">;
  pages: readonly Pick<Bootstrap["pages"][number], "id" | "space_id">[];
  spaces: readonly Pick<Bootstrap["spaces"][number], "id">[];
};

const held = ({ pages, spaces }: AccessData) => [...pages.map((p) => `${p.id}:${p.space_id}`), ...spaces.map((s) => s.id)];

function mayHaveLost(before: AccessData, now: AccessData) {
  if (before.accessVersion !== now.accessVersion || before.user.isAdmin !== now.user.isAdmin) return true;
  if (before.workspace.role !== now.workspace.role || before.workspace.guest !== now.workspace.guest) return true;
  const still = new Set(held(now));
  return held(before).some((key) => !still.has(key));
}

export function useAccessLosses(boot: AccessData) {
  const [seen, setSeen] = useState({ boot, losses: 0 });
  if (seen.boot === boot) return seen.losses;
  const losses = seen.losses + (mayHaveLost(seen.boot, boot) ? 1 : 0);
  setSeen({ boot, losses });
  return losses;
}
