"use client";
// The text of a PDF page for screen readers, beside the canvas it is drawn
// on. Mounted once the page is near, so that a long PDF is not read whole.
import { useAbortableTask } from "./use-abortable-task";
import { z } from "zod";
import { memo, useCallback, useState } from "react";
import { loadPdf, pageText, type PdfDocument } from "@/modules/ui/ui/pdf-loader";
import { useT } from "@/modules/i18n/ui/i18n";

const address = z.string();
const isAddress = (source: string | PdfDocument): source is string => address.safeParse(source).success;

// `source`: the file's address, or the document already open.
// `sayEmpty`: tells when there is no text (a scan).
export const PdfPageText = memo(function PdfPageText({ source, page, sayEmpty = false }: { source: string | PdfDocument; page: number; sayEmpty?: boolean }) {
  const t = useT();
  const [result, setResult] = useState<{ source: string | PdfDocument; page: number; text: string } | null>(null);
  const text = result && result.source === source && result.page === page ? result.text : null;
  const read = useCallback(async () => {
    const doc = isAddress(source) ? await loadPdf(source) : source;
    return { source, page, text: await pageText(doc, page) };
  }, [source, page]);
  useAbortableTask(read, { onSuccess: setResult, onError: () => setResult(null) });
  if (text === null || (!text && !sayEmpty)) return null;
  return <p className="sr-only">{text || t("Diese Seite enthält keinen Text.", "This page has no text.")}</p>;
});
