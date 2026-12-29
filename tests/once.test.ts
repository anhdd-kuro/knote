// A dialog's button creates once, however often it is clicked while the
// request runs (modules/shared/once.ts), and every create dialog uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOnce } from "../modules/shared/once";

test("a second click while the work runs does nothing; afterwards it runs again", async () => {
  const shown: boolean[] = [];
  const run = createOnce((busy) => shown.push(busy));
  let made = 0;
  let answer!: () => void;
  const create = async () => {
    made++;
    await new Promise<void>((done) => (answer = done));
    return made;
  };
  const first = run(create);
  assert.equal(made, 1, "started while the click is handled");
  assert.equal(await run(create), undefined);
  assert.equal(await run(create), undefined);
  answer();
  assert.equal(await first, 1);
  assert.equal(made, 1);
  const next = run(create);
  answer();
  assert.equal(await next, 2);
  assert.deepEqual(shown, [true, false, true, false]);
});

test("work that fails lets the next click try again", async () => {
  const run = createOnce();
  await assert.rejects(run(async () => Promise.reject(new Error("offline"))), /offline/);
  assert.equal(await run(() => "made"), "made");
});

test("the create forms run through it", () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const app = read("modules/app-shell/ui/workspace-app.tsx");
  for (const [action, guard] of [["space.create", "creatingSpace.run("], ["template.save", "savingTemplate.run("], ["page.create", "creatingPage.run("]] as const) {
    const form = app.slice(app.lastIndexOf("onSubmit={", app.lastIndexOf(`action: "${action}"`)), app.lastIndexOf(`action: "${action}"`));
    assert.ok(form.includes(guard), `${action} is guarded`);
  }
  for (const file of ["modules/screens/ui/editor.tsx", "modules/screens/ui/database-view.tsx", "modules/databases/ui/row-document.tsx", "modules/tasks/ui/my-records.tsx", "modules/auth/ui/sso-mappings.tsx", "modules/chat/ui/channel-settings.tsx", "modules/calls/ui/call-features.tsx", "modules/settings/ui/user/groups.tsx", "modules/settings/ui/admin/branding.tsx"])
    assert.match(read(file), /useOnce\(\)/, file);
  // A closing dialog still stands there for its animation.
  assert.match(read("modules/ui/ui/ui.tsx"), /onSubmitCapture=\{open \? undefined : swallow\}/);
});
