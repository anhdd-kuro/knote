import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { act, mount, win } from "./helpers/react-page";
import { z } from "zod";
import type { Space } from "../modules/shared/types";

const { SpaceManager } = await import("../modules/settings/ui/space-manager");
const command = z.looseObject({ action: z.string() });
const target = { id: "restricted", name: "Restricted", path: [] };

for (const from of [null, "previous"]) {
  test(`a private space from ${from ?? "the top level"} stays private until the new parent accepts it, including a retry`, async (t) => {
    const page = mount();
    t.after(() => page.end());
    const space: Space = { id: "space", workspace_id: "w", name: "Plans", icon: "", owner_id: "u", visibility: "private", version: 4, parent_id: from };
    const writes: z.infer<typeof command>[] = [];
    let refused = true;
    let undoVersion: number | undefined;
    let closed = false;
    let confirmed = false;
    Object.assign(win, { confirm: () => confirmed });
    t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/command") return Response.json({});
      const body = command.parse(JSON.parse(String(init?.body)));
      if (body.action === "space.access") return Response.json({ people: [], groups: [], members: [], canGrant: false });
      if (body.action === "space.moveCheck") {
        return Response.json({ top: true, spaces: [target], move: body.parentId ? { access: "parent", back: true } : null });
      }
      if (body.action === "space.update" || body.action === "space.move") writes.push(body);
      if (body.action === "space.move" && refused) return Response.json({ error: "Permission refused" }, { status: 403 });
      return Response.json({ ok: true });
    });
    await page.draw(h(SpaceManager, {
      space, mayMove: true, parentName: from ?? undefined, onDone: async () => {},
      onClose: () => { closed = true; },
      onMoved: (_to, _back, version) => { undoVersion = version; },
    }));
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Übergeordneter Bereich"]');
    assert.ok(select);
    await act(async () => {
      select.value = target.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const access = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((button) => button.textContent?.includes("Zugriff"));
    assert.ok(access);
    await act(async () => access.click());
    const inherit = document.querySelector<HTMLInputElement>('input[name="subspace-visibility"][value="team"]');
    assert.ok(inherit);
    await act(async () => inherit.click());
    const save = async () => {
      const form = document.querySelector<HTMLFormElement>("form.sd-form");
      assert.ok(form);
      await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    };
    await save();
    assert.equal(writes.length, 0);
    confirmed = true;
    await save();
    assert.equal(closed, false);
    assert.deepEqual(writes.map((w) => w.action), ["space.update", "space.move"]);
    assert.equal(writes[0].private, true);
    assert.equal(writes[0].visibility, "private");
    assert.equal(writes[0].version, 4);
    assert.equal(writes[1].parentId, target.id);
    assert.deepEqual(writes[1].changeAccess, { version: 5, visibility: "team" });
    refused = false;
    await save();
    assert.equal(writes[2].private, true);
    assert.equal(writes[2].version, 5);
    assert.deepEqual(writes[3].changeAccess, { version: 6, visibility: "team" });
    assert.equal(undoVersion, 7);
    assert.equal(closed, true);
  });
}
