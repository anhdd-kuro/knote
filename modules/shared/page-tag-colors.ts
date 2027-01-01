export const PAGE_TAG_COLORS = ["gray", "blue", "green", "red", "yellow", "orange", "purple", "pink", "teal"] as const;
export type PageTagColor = (typeof PAGE_TAG_COLORS)[number];
