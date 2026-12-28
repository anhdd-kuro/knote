export const FILE_THUMB_WIDTH = 640;
export const FILE_THUMB_HEIGHT = 480;

const SHOWN_FILE = /^\/api\/(?:files|share\/[^/?#]+\/files)\/[^/?#]+$/;
export const fileThumbUrl = (url: string) => (SHOWN_FILE.test(url) ? `${url}?w=${FILE_THUMB_WIDTH}` : url);
export const asksForThumb = (params: URLSearchParams) =>
  params.get("w") === String(FILE_THUMB_WIDTH) && [...params.keys()].every((name) => name === "w" || name === "v");
