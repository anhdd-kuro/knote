// What a click on a mail's attachment does (#1985): pictures and PDFs open
// in the app's viewers, everything else is saved. The type a viewer gets
// comes from this list, never from the mail: HTML, SVG and whatever else
// could run in the app's origin is never opened, however it is named.
const PICTURES = new Map(Object.entries({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
}));

export type AttachmentView = { kind: "image" | "pdf"; mime: string };

export function attachmentView(file: { mimeType?: string | null; filename?: string | null }): AttachmentView | null {
  const mime = (file.mimeType ?? "").split(";")[0].trim().toLowerCase();
  const picture = /^image\/([a-z]+)$/.exec(mime)?.[1];
  const image = picture && PICTURES.get(picture);
  if (image) return { kind: "image", mime: image };
  if (mime === "application/pdf" || mime === "application/x-pdf") return { kind: "pdf", mime: "application/pdf" };
  // Many programs send files without a type of their own: the name says it.
  if (mime && mime !== "application/octet-stream") return null;
  const extension = /\.([a-z0-9]+)$/i.exec((file.filename ?? "").trim())?.[1].toLowerCase() ?? "";
  if (extension === "pdf") return { kind: "pdf", mime: "application/pdf" };
  const fallback = PICTURES.get(extension);
  return fallback ? { kind: "image", mime: fallback } : null;
}
