import * as Y from "yjs";

type Command = { action?: string; client?: string; update?: string } | null | undefined;

// Whether a request body is an open editor's own save (it names its editor
// session; the save before an export or a move does not) that writes `text`:
// the save carries the change itself, not the document as HTML.
export function autosaveWrites(body: Command, text: string) {
  if (!body?.client || !body.update || !body.action?.endsWith("document.sync")) return false;
  return Y.decodeUpdate(Buffer.from(body.update, "base64")).structs.some(
    (s) => s instanceof Y.Item && s.content instanceof Y.ContentString && s.content.str.includes(text),
  );
}
