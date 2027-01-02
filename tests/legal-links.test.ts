import { test } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { legalLinks } from "../modules/platform/legal-links";

test("legal links appear only when set, and only as web addresses", () => {
  delete process.env.IMPRINT_URL;
  delete process.env.PRIVACY_URL;
  assert.deepEqual(legalLinks(), {});
  process.env.IMPRINT_URL = "https://example.com/impressum";
  assert.deepEqual(legalLinks(), { imprint: "https://example.com/impressum" });
  process.env.PRIVACY_URL = "javascript:alert(1)";
  assert.deepEqual(legalLinks(), { imprint: "https://example.com/impressum" });
  process.env.PRIVACY_URL = " https://example.com/datenschutz ";
  assert.deepEqual(legalLinks(), { imprint: "https://example.com/impressum", privacy: "https://example.com/datenschutz" });
  delete process.env.IMPRINT_URL;
  delete process.env.PRIVACY_URL;
});

test("every page for people without an account has them", () => {
  const routes = globSync("src/routes/*.tsx");
  const pages = ["forms", "ticket", "report", "templates", "meet", "book", "collect", "share-screen"].flatMap((name) => {
    const family = routes.filter((file) => file.startsWith("src/routes/" + name + "."));
    assert.ok(family.length > 0, name);
    return family;
  });
  assert.ok(pages.length >= 14, pages.join(", "));
  pages.push("modules/appointments/ui/booking-not-found.tsx", "modules/collect/ui/collect-not-found.tsx");
  for (const file of pages) {
    const source = readFileSync(file, "utf8");
    // Check each returned page, including early exits and both template previews.
    const screens = source.split(/\breturn\s+(?=\(|<)/).slice(1);
    assert.ok(screens.length, file);
    for (const screen of screens) assert.match(screen, /<LegalFooter\b/, file);
  }
});
