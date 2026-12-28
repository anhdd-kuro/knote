export const FILE_THUMB_WIDTH = 360;

export const fileThumbUrl = (url: string) => (/^\/api\/files\/[^/?#]+$/.test(url) ? `${url}?w=${FILE_THUMB_WIDTH}` : url);
export const asksForThumb = (params: URLSearchParams) => params.get("w") === String(FILE_THUMB_WIDTH);
