"use client";
// Shared by the PDF viewer, the side panel (pdf-annotations.tsx) and the
// stacked pages of a block (pdf-pages.tsx).
import { useCallback, useState } from "react";
import { useAbortableTask } from "./use-abortable-task";
import type { PageSize } from "@/modules/shared/ink/coords";
import type { PdfDocument } from "@/modules/ui/ui/pdf-render";

// Page 1's size (PDF points), once the document is there: the pages not
// drawn yet take its proportions (#728) rather than a canvas's default
// 2:1, so the pages above a jump do not grow after it and pages coming
// near do not all grow at once. Most PDFs have one page size throughout.
// undefined while it is asked for, null when it could not be read.
export function useFirstPageSize(doc: PdfDocument | null): PageSize | null | undefined {
  const [size, setSize] = useState<{ doc: PdfDocument; size: PageSize | null } | null>(null);
  const firstPage = useCallback(async () => {
    if (!doc) return null;
    const page = await doc.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    return { doc, size: width > 0 && height > 0 ? { width, height } : null };
  }, [doc]);
  useAbortableTask(firstPage, {
    onSuccess: setSize,
    onError: () => { if (doc) setSize({ doc, size: null }); },
  });
  if (!doc) return null;
  return size && size.doc === doc ? size.size : undefined;
}
