// The pages a share link or a publication serves, for the question whether
// everybody who may read a document may open a target of its links
// (modules/document-model/link-labels-server.ts everyReaderMayOpen).
// publishing sits above the documents, so this module may not import it:
// modules/api/document-registrations.ts registers publication.ts
// servedPageIds() when it loads (modules/api/api.ts imports it). Asking with
// nothing registered throws (ServedPagesNotRegisteredError, an HTTP 500), never
// says "served alike": the title of a page outside a link would show in it. On
// globalThis because bundles may hold this module more than once.
type ServedPages = (token: string) => Promise<ReadonlySet<string>>;
const holder: typeof globalThis & { flowplanServedPages?: ServedPages } = globalThis;

export function registerServedPages(served: ServedPages): void {
  holder.flowplanServedPages = served;
}

// The error of a missing registration, recognised by its code (not by
// `instanceof`: a bundle may hold another copy of this class).
export const SERVED_PAGES_NOT_REGISTERED = "SERVED_PAGES_NOT_REGISTERED";
export class ServedPagesNotRegisteredError extends Error {
  readonly code = SERVED_PAGES_NOT_REGISTERED;
  constructor() {
    super('The pages of a share link are not registered: import "@/modules/api/document-registrations" (api.ts does) before a page of a shared or published tree is renamed or indexed (modules/document-model/served-pages.ts).');
    this.name = "ServedPagesNotRegisteredError";
  }
}

// For a caller that passes over other errors (modules/documents/link-titles.ts).
export const isServedPagesNotRegistered = (cause: unknown): boolean => {
  const error: { code?: unknown } | undefined = cause == null ? undefined : Object(cause);
  return error?.code === SERVED_PAGES_NOT_REGISTERED;
};

export function registeredServedPages(): ServedPages {
  const served = holder.flowplanServedPages;
  if (!served) throw new ServedPagesNotRegisteredError();
  return served;
}
