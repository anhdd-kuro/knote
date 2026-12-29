// The places outside the documents that name a tag without carrying it, for
// "Unbenutzte Tags löschen" (./tag-usage-server.ts): the templates of the
// journals and the graphs of the workflows. journal and workflows sit beside
// the documents and use them, so documents may not import them:
// modules/api/document-registrations.ts registers their readers when it loads
// (modules/api/api.ts imports it). Asking with nothing registered throws
// (TagPlacesNotRegisteredError, an HTTP 500), never says "unused": the tag
// would be deleted although a workflow or a template names it. On globalThis
// because bundles may hold this module more than once.
export type TagPlaces = {
  // The HTML of the journals' templates that contains one of the texts.
  journalTemplates(workspaceId: string, containing: readonly string[]): Promise<string[]>;
  // Of each workflow the graph of its draft, and of the version that runs as stored.
  workflowGraphs(workspaceId: string): Promise<{ draft: object | null; active: string | null }[]>;
};
const holder: typeof globalThis & { flowplanTagPlaces?: TagPlaces } = globalThis;

export function registerTagPlaces(places: TagPlaces): void {
  holder.flowplanTagPlaces = places;
}

// The error of a missing registration, recognised by its code (not by
// `instanceof`: a bundle may hold another copy of this class).
export const TAG_PLACES_NOT_REGISTERED = "TAG_PLACES_NOT_REGISTERED";
export class TagPlacesNotRegisteredError extends Error {
  readonly code = TAG_PLACES_NOT_REGISTERED;
  constructor() {
    super('The places that name tags are not registered: import "@/modules/api/document-registrations" (api.ts does) before the use of tags is counted (modules/documents/tag-places.ts).');
    this.name = "TagPlacesNotRegisteredError";
  }
}

export function tagPlaces(): TagPlaces {
  const places = holder.flowplanTagPlaces;
  if (!places) throw new TagPlacesNotRegisteredError();
  return places;
}
