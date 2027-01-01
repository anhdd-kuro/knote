"use client";
// A picture or PDF that only this browser can read, open in the app's
// viewers: a mail's attachment (#1985), a file of an encrypted folder
// (#1662). From its bytes, nothing is uploaded or fetched; what needs the
// server (annotations, versions, flashcards) is not offered for it. Part of
// the tree of whoever shows it, so it closes with the mail or folder and
// when they lock. The app's own host (PdfViewerHost) takes no such address.
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { useSubscription } from "@/modules/ui/ui/effects";
import { Suspense, useCallback, useState, type MouseEvent } from "react";
import type { AttachmentView } from "@/modules/ui/mail-app/attachment-view";
import { ImagesViewer } from "@/modules/editor-kit/ui/image-viewer";
import { slot } from "@/modules/ui/host-slots";
import { useViewerEntry } from "@/modules/ui/ui/use-viewer-entry";
import { ViewerLayer } from "@/modules/ui/ui/viewer-layer";
import { ViewerLoading } from "@/modules/ui/ui/viewer-state";

// Resolve the shell's lazy dialog only when a local PDF is shown.
function PdfViewerDialog(props: { src: string; title: string; onClose: () => void }) {
  const [Dialog] = useState(() => slot("PdfViewerDialog"));
  return <Dialog {...props} />;
}

type Shown = { kind: AttachmentView["kind"]; mime: string; src: string; name: string; from: Element | null; release: () => void };

export function useLocalFileViewer() {
  const [shown, setShown] = useViewerEntry<Shown>();
  const active = useLiveRef(setShown);
  // The bytes are kept only while they are shown.
  useSubscription(() => shown?.release ?? (() => {}), [shown]);
  const show = useCallback(
    async (view: AttachmentView, name: string, bytes: Uint8Array, from: Element | null) => {
      if (!active.current) return;
      const blob = new Blob([Uint8Array.from(bytes)], { type: view.mime });
      if (view.kind === "image") {
        const src = URL.createObjectURL(blob);
        return active.current({ ...view, src, name, from, release: () => URL.revokeObjectURL(src) });
      }
      const { holdPdf } = await import("@/modules/ui/ui/pdf-loader");
      if (active.current) active.current({ ...view, name, from, ...holdPdf(blob) });
    },
    [active],
  );
  const close = useCallback(() => setShown(null), [setShown]);
  const viewer = !shown ? null : shown.kind === "image" ? (
    <ImagesViewer images={[{ src: shown.src, alt: shown.name, mime: shown.mime }]} index={0} onClose={close} from={shown.from} />
  ) : (
    <ViewerLayer>
      {/* Clicks in the viewer are not the page's below (React's tree goes on through a portal). */}
      <div onClick={(event: MouseEvent) => event.stopPropagation()}>
        <Suspense fallback={<ViewerLoading title={shown.name} onClose={close} />}>
          <PdfViewerDialog key={shown.src} src={shown.src} title={shown.name} onClose={close} />
        </Suspense>
      </div>
    </ViewerLayer>
  );
  return { show, viewer };
}
