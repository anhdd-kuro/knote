// A failed move must leave private content private, including on retry and undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createdResult } from "./helpers/created-result";
import type { Space } from "../modules/shared/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "space-move-access-"));
const { one } = await import("../modules/platform/db");
const { command } = await import("../modules/api/api");
const { moveSubspace } = await import("../modules/workspaces/subspaces");
const { spaceRole } = await import("../modules/workspaces/permissions");
const { owner, editor, viewer, wid } = await import("./helpers/workflow-setup");
const makeSpace = async (who: typeof owner, name: string) =>
  createdResult(await command(who, { action: "space.create", workspaceId: wid, name, private: true })).id;
const read = async (id: string) => {
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", id);
  assert.ok(space?.version);
  return space;
};

test("inheritance and its undo change the parent and visibility together, with the expected version and target rights", async () => {
  const source = await makeSpace(editor, "Private");
  const destination = await makeSpace(owner, "Restricted");
  const move = (version: number, parentId: string | null, visibility: Space["visibility"], actor = editor) =>
    command(actor, { action: "space.move", workspaceId: wid, spaceId: source, parentId, changeAccess: { version, visibility } });
  const give = (userId: string, role: "viewer" | "editor") =>
    command(owner, { action: "grant.set", resourceId: destination, userId, role });
  await give(viewer.id, "viewer");
  await give(editor.id, "editor");
  await command(editor, { action: "space.moveCheck", spaceId: source, parentId: destination, private: false });
  const original = await read(source);
  const version = original.version!;
  // The target became read-only after confirmation, before saving.
  await give(editor.id, "viewer");
  await assert.rejects(move(version, destination, "team"), { status: 403 });
  assert.deepEqual(await read(source), original);
  assert.equal(await spaceRole(viewer, await read(source)), null);
  await give(editor.id, "editor");
  await assert.rejects(move(version + 1, destination, "team"), { status: 409 });
  assert.deepEqual(await read(source), original);
  await move(version, destination, "team");
  const moved = await read(source);
  assert.equal(moved.parent_id, destination);
  assert.equal(moved.visibility, "team");
  assert.equal(moved.version, version + 1);
  assert.equal(await spaceRole(viewer, moved), "viewer");
  // The source was read for another move before this one committed. The
  // write must compare the stored version too, not only that old snapshot.
  await assert.rejects(moveSubspace(editor, original, destination, { version, visibility: "team" }), { status: 409 });
  assert.deepEqual(await read(source), moved);
  // No stale retry can move it again, nor broaden the top-level audience.
  await assert.rejects(move(version + 1, null, "private"), { status: 403 });
  await assert.rejects(move(version, null, "team", owner), { status: 409 });
  assert.deepEqual(await read(source), moved);
  await move(version + 1, null, "private", owner);
  const restored = await read(source);
  assert.equal(restored.parent_id, null);
  assert.equal(restored.visibility, "private");
  assert.equal(restored.version, version + 2);
  assert.equal(await spaceRole(viewer, restored), null);
});
