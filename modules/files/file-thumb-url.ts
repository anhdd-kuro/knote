export const FILE_THUMB_WIDTH = 640;
export const FILE_THUMB_HEIGHT = 480;

const SHOWN_FILE = /^\/api\/(?:files|share\/[^/?#]+\/files)\/[^/?#]+$/;
export const fileThumbUrl = (url: string) => (SHOWN_FILE.test(url) ? `${url}?w=${FILE_THUMB_WIDTH}` : url);
export { asksForSmall as asksForThumb } from "@/modules/shared/offline-keys";
