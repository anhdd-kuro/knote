import { test } from "node:test";
import assert from "node:assert/strict";
import { DOCUMENT_FORMAT, FORMAT_HEADER } from "../modules/shared/document-format";
import { installWorker } from "./helpers/offline-worker";

test("a background refresh requests the current document format before replacing the offline copy", async () => {
  const page = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
  const url = `/api/pages/${page}`;
  const html = '<nav data-library-nav="true"></nav>';
  const formats: (string | null)[] = [];
  const worker = installWorker(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/bootstrap") return Response.json({ user: { id: "ada" } });
    if (pathname === "/api/offline/changes") return Response.json({ pages: [page], changed: [page], rows: {}, files: [], now: "1" });
    if (pathname === url) {
      const format = request.headers.get(FORMAT_HEADER);
      formats.push(format);
      if (format !== String(DOCUMENT_FORMAT)) return Response.json({ error: "Older editor" }, { status: 409 });
      return Response.json({ html });
    }
    return Response.json({});
  });
  await worker.use("ada");
  const settings = await worker.caches.open("flowplan-settings");
  await settings.put("/__flowplan-offline", Response.json({ user: "ada", workspace: "garden" }));
  const data = await worker.caches.open("flowplan-data-v1");
  await data.put(url, Response.json({ html: "old text" }));
  await worker.refresh();
  assert.deepEqual(formats, [String(DOCUMENT_FORMAT)]);
  assert.deepEqual(await (await data.match(url))?.json(), { html });
});
