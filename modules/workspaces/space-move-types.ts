import { z } from "zod";

// A move that changes who can read a space must apply to the version seen
// when choosing the destination, including a preceding metadata save.
export const moveAccessSchema = z.object({
  version: z.number().int().positive(),
  visibility: z.enum(["private", "team"]),
});
export type MoveAccess = z.infer<typeof moveAccessSchema>;

export type SpaceMovePeople = { total: number; names: string[] };
export type SpaceMoveChange = { gains: SpaceMovePeople; loses: SpaceMovePeople; writes: SpaceMovePeople; reads: SpaceMovePeople };
export type SpaceMoveCheck = {
  // Whether it may lie at the top level.
  top: boolean;
  // Where it may go, in the sidebar's order; `path` names the spaces above
  // that the person sees.
  spaces: { id: string; name: string; path: string[] }[];
  move: {
    // Who sees it there: its own list, whoever sees the new parent, or
    // everyone in the workspace.
    access: "own" | "parent" | "team";
    // Who gets, loses or changes access. Null: not for this person to know,
    // because the lists of who has access are not open to them.
    change: SpaceMoveChange | null;
    // Who reads along at the new place, besides the people in `change`.
    // The AI, by a lock of a space above: null when nothing changes.
    ai: "opens" | "closes" | null;
    // The Git export of a space above that copies it to a repository from
    // then on; its name only for who sees that space.
    git: { name: string | null } | null;
    // The caller's own private space gets open to their trusted contacts
    // (modules/auth/emergency-access.ts: private spaces at the top level).
    emergency: boolean;
    // Its new place is in a private space, which is deleted with everything
    // in it when its owner's account is (modules/auth/account-deletion.ts).
    account: boolean;
    // Whether the person could move it back.
    back: boolean;
  } | null;
};
