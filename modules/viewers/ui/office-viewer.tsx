"use client";
// The content preview (#562) for uploaded presentations (.pptx, .odp) and
// text documents (.docx, .odt): openOffice() opens it from anywhere
// (viewer-host.tsx). A .ppt or .doc is only downloaded.
import { lazy } from "react";
import { loadView } from "@/modules/ui/ui/load-view";
import { ViewerHost, openViewer } from "./viewer-host";
import { OFFICE } from "./viewer-kinds";
import { ViewerLayer } from "@/modules/ui/ui/viewer-layer";

const OfficeViewerDialog = lazy(() => loadView(() => import("./office-viewer-dialog"), { viewer: true }));

export function openOffice(src: string, title: string) {
  openViewer(OFFICE.event, src, title);
}

export function OfficeViewerHost() {
  return <ViewerHost viewer={OFFICE}>{(file, close) => <OfficeViewerDialog key={file.n} src={file.src} title={file.title} onClose={close} />}</ViewerHost>;
}
