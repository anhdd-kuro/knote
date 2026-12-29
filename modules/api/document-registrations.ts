// Tells the documents what they may not import, because it sits beside or above
// them: which pages a share link or publication serves
// (modules/document-model/served-pages.ts, for the titles in link texts), and
// where journals and workflows name tags (modules/documents/tag-places.ts).
// api.ts (so every route handler, data-steps.ts and the job worker) imports this
// file; each loader runs the function of its module on the first call.
import { registerServedPages } from "@/modules/document-model/served-pages";
import { registerTagPlaces } from "@/modules/documents/tag-places";

registerServedPages(async (token) => (await import("@/modules/publishing/publication")).servedPageIds(token));

registerTagPlaces({
  journalTemplates: async (workspaceId, containing) => (await import("@/modules/journal/tag-places")).journalTemplates(workspaceId, containing),
  workflowGraphs: async (workspaceId) => (await import("@/modules/workflows/tag-places")).workflowGraphs(workspaceId),
});
