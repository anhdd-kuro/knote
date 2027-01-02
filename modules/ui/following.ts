import type { ScrollTrack } from "./scroll-follow";

// What follows scrolling now (modules/ui/scroll-follow.ts). A file of its own:
// modules/ui/ui/layer-host.ts is on every page, also before the sign-in, and
// only asks whether.
// `base`: the element's own `translate` (without the following).
type Following = { tracks: ScrollTrack[]; animations: Animation[]; base: string };
export const following = new WeakMap<Element, Following>();

/** Whether `el` follows scrolling (it is then the frame of fixed boxes in it). */
export const isFollowing = (el: Element | null | undefined) => !!el && following.has(el);
