// "space.moveCheck": before a space goes into another one or to the top level
// (space.move, #2014) – the places it may go to and what the chosen one
// changes about who sees it. Both come from the same checks as the move
// itself: modules/workspaces/subspaces.ts checkSpaceMove(), modules/workspaces/permissions.ts spaceRole().
import { z } from "zod";
import { spaceClosedToAi } from "@/modules/ai/access";
import { aiInWorkspace } from "@/modules/ai/resolve";
import { HttpError } from "@/modules/platform/http-error";
import { all, writeGeneration } from "@/modules/platform/db";
import { hasEmergencyContact } from "@/modules/auth/emergency-access";
import { memberRole, requireMember, spaceRole } from "@/modules/workspaces/permissions";
import { privateSpaceOf } from "@/modules/workspaces/private-spaces";
import { primeMemo } from "@/modules/platform/read-memo";
import { gitExportsTaking } from "@/modules/import-export/space-git-export";
import { checkSpaceMove, requireMovableSpace } from "@/modules/workspaces/subspaces";
import { storedAncestors, canManageSpace } from "@/modules/workspaces/space-manage";
import { inTreeOrder } from "@/modules/workspaces/subspace-tree";
import type { SpaceMoveCheck, SpaceMoveChange } from "@/modules/workspaces/space-move-types";
export type { SpaceMoveCheck, SpaceMovePeople, SpaceMoveChange } from "@/modules/workspaces/space-move-types";
import type { Identity, Role, Space } from "@/modules/shared/types";
import { requireSpaceManager } from "@/modules/workspaces/workspace-lifecycle";

const uuid = z.string().uuid();
const NAMED = 5;
const RANK = { viewer: 1, editor: 2, owner: 2 } as const;

const allowed = async (check: Promise<unknown>) => {
  try {
    await check;
    return true;
  } catch (error) {
    if (error instanceof HttpError) return false;
    throw error;
  }
};

// The space whose settings say who sees `space` (modules/workspaces/subspace-tree.ts
// accessSpace, from the stored rows).
async function deciding(space: Space) {
  return (await privateSpaceOf(space)) ?? (await storedAncestors(space)).at(-1) ?? space;
}
// Who may see the list of who has access: as for "space.access".
async function seesAccess(user: Identity, space: Space) {
  return (await memberRole(user, space.workspace_id)) === "owner" || (!!space.parent_id && (await canManageSpace(user, space)));
}

// Everyone of the workspace whose role in the space differs afterwards.
async function changeOf(user: Identity, before: Space, after: Space): Promise<SpaceMoveChange | null> {
  const from = await deciding(before),
    to = await deciding(after);
  const names = (): string[] => [];
  const change = { gains: names(), loses: names(), writes: names(), reads: names() };
  if (from.id !== to.id || from.visibility !== to.visibility) {
    if (!(await seesAccess(user, from)) || !(await seesAccess(user, to))) return null;
    const wid = before.workspace_id;
    const since = writeGeneration();
    const people = await all<{ id: string; name: string; role: Role; guest: number }>(
      "SELECT u.id,u.name,m.role,CASE WHEN g.user_id IS NULL THEN 0 ELSE 1 END guest FROM members m JOIN users u ON u.id=m.user_id LEFT JOIN workspace_guests g ON g.workspace_id=m.workspace_id AND g.user_id=m.user_id WHERE m.workspace_id=? ORDER BY lower(u.name)",
      wid,
    );
    // The memberships at once, not one query per person.
    primeMemo(people.flatMap((p): [string, Role | boolean][] => [[`member:${wid}:${p.id}`, p.role], [`guest:${wid}:${p.id}`, !!Number(p.guest)]]), since);
    for (const person of people) {
      const who = { id: person.id };
      const was = await spaceRole(who, before),
        is = await spaceRole(who, after);
      const list = !was && is ? "gains" : was && !is ? "loses" : was && is && RANK[was] !== RANK[is] ? (RANK[is] > RANK[was] ? "writes" : "reads") : null;
      if (list) change[list].push(person.name);
    }
  }
  const people = (names: string[]) => ({ total: names.length, names: names.slice(0, NAMED) });
  return { gains: people(change.gains), loses: people(change.loses), writes: people(change.writes), reads: people(change.reads) };
}

// The lock is judged as every AI feature does (modules/ai/access.ts).
async function aiChange(before: Space, after: Space) {
  if (!(await aiInWorkspace(before.workspace_id))) return null;
  const closed = await spaceClosedToAi(before);
  if (closed === (await spaceClosedToAi(after))) return null;
  return closed ? "opens" : "closes";
}
async function gitChange(user: Identity, before: Space, after: Space) {
  const already = new Set((await gitExportsTaking(before)).map((s) => s.id));
  const added = (await gitExportsTaking(after)).find((s) => !already.has(s.id));
  return added ? { name: (await spaceRole(user, added)) ? added.name : null } : null;
}

// Whose account takes the space along when it is deleted: the owner of the
// private top-level space it is or lies in.
async function goesWith(space: Space) {
  const top = (await storedAncestors(space)).at(-1) ?? space;
  return top.visibility === "private" && !top.parent_id ? (top.owner_id ?? null) : null;
}

async function accountChange(before: Space, after: Space) {
  const owner = after.parent_id ? await goesWith(after) : null;
  return !!owner && owner !== (await goesWith(before));
}

// { spaceId, parentId?, private? }: without `parentId` only the places.
// `private`: who sees the space as it is about to be saved. Changes nothing.
export async function spaceMoveCheck(user: Identity, b: z.core.$loose["in"]): Promise<SpaceMoveCheck> {
  const space = await requireSpaceManager(user, uuid.parse(b.spaceId));
  await requireMember(user, space.workspace_id, "editor");
  await requireMovableSpace(user, space);
  const parentId = b.parentId === undefined ? undefined : b.parentId === null ? null : uuid.parse(b.parentId);
  const top = await allowed(checkSpaceMove(user, space, null));
  const stored = await all<Space>("SELECT * FROM spaces WHERE workspace_id=? AND deleted_at IS NULL ORDER BY position,seq", space.workspace_id);
  const spaces: SpaceMoveCheck["spaces"] = [];
  for (const target of inTreeOrder(stored)) {
    const role = await spaceRole(user, target);
    if ((role !== "editor" && role !== "owner") || !(await allowed(checkSpaceMove(user, space, target.id)))) continue;
    const path: string[] = [];
    for (const above of await storedAncestors(target)) if (await spaceRole(user, above)) path.unshift(above.name);
    spaces.push({ id: target.id, name: target.name, path });
  }
  if (parentId === undefined) return { top, spaces, move: null };
  await checkSpaceMove(user, space, parentId);
  const visibility = b.private === undefined ? space.visibility : z.boolean().parse(b.private) ? "private" : "team";
  const after: Space = { ...space, parent_id: parentId, visibility };
  return {
    top,
    spaces,
    move: {
      access: visibility === "private" ? "own" : parentId ? "parent" : "team",
      change: await changeOf(user, space, after),
      ai: await aiChange(space, after),
      git: await gitChange(user, space, after),
      // Only the owner is told: whose contacts these are is theirs to know.
      emergency: visibility === "private" && !parentId && !!space.parent_id && space.owner_id === user.id && (await hasEmergencyContact(user.id)),
      account: await accountChange(space, after),
      back: (await canManageSpace(user, after)) && (await allowed(checkSpaceMove(user, after, space.parent_id ?? null))),
    },
  };
}
