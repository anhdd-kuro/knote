"use client";
// Keeps the presenter's window of a pptx out of /presenter's own bundle.
import dynamic from "@/modules/ui/ui/lazy-view";
import { loadView } from "@/modules/ui/ui/load-view";

export const SlidesPresenter = dynamic(() => loadView(() => import("./presenter")), { ssr: false });
