import { elementOf } from "@/modules/ui/dom-target";
import type { EditorView } from "@tiptap/pm/view";
import { isFollowing } from "@/modules/ui/scroll-follow";

// Where a menu or popover that floats above the content is rendered: inside
// the open dialog its button sits in (a database record, #232), else in
// <body>. A modal dialog turns pointer events off on <body> and treats every
// press outside its content as one outside the dialog – a menu in <body>
// would take no clicks, and its own "click elsewhere" would close it. Inside
// the dialog it stays clickable and within the dialog's focus trap. Dialogs
// hold no transform once open (app/globals.css, .modal), so position: fixed
// still means the window there. A popover that moves with the page while it
// scrolls (modules/ui/scroll-follow.ts, #1189) is no such place: its `translate`
// makes it the frame of fixed boxes in it (placed off, cut off by its
// edges), so what opens from it goes to the dialog around it or <body>, and
// follows the page as it does.
export function layerHost(from: Element | null | undefined): HTMLElement {
  let dialog = from?.closest<HTMLElement>('[role="dialog"]') ?? null;
  while (dialog && isFollowing(dialog)) dialog = dialog.parentElement?.closest<HTMLElement>('[role="dialog"]') ?? null;
  return dialog ?? document.body;
}

// The dialog that lies on top, for what is opened by an event of the window
// and does not know where from (modules/ui/ui/viewer-layer.tsx).
export function openModal(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"][data-state="open"]')].at(-1) ?? null;
}

// Escape while the focus is in such a menu or popover (marked data-layer)
// inside a dialog: the menu closes, not the dialog (modules/ui/ui/ui.tsx,
// Modal). Radix sees Escape on the document before the menu does; the
// dialog keeps it from closing (preventDefault) and marks the event, so the
// menu still takes it.
const layerEscapes = new WeakSet<Event>();
export function keepDialogForLayer(dialog: Element | null, event: KeyboardEvent) {
  const layer = elementOf(event.target)?.closest("[data-layer]");
  if (!dialog || !layer || !dialog.contains(layer)) return;
  event.preventDefault();
  layerEscapes.add(event);
}
// Whether Escape was left to the menu (it is defaultPrevented all the same).
export function escapeForLayer(event: Event) {
  return layerEscapes.has(event);
}

// Escape for what floats beside the text while the focus stays there (the
// menu over a selection, a link's card): `close` gets it before any dialog
// and nothing else does, unless it returns false. Taken on the window: Radix
// hears it on the document, and an Escape its dialog keeps from closing
// (preventDefault) no longer reaches the editor's own keys.
export function takeEscape(close: (event: KeyboardEvent) => boolean | void) {
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing || close(event) === false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("keydown", key, true);
  return () => window.removeEventListener("keydown", key, true);
}
// The same for what the editor's own keys close (the "/" menu, the lists
// after "#" and ":", a calculation hint): while `open`, they get it first.
export function takeTextEscape(view: () => EditorView | null | undefined, open: () => boolean) {
  return takeEscape((event) => {
    const text = view();
    if (!text || text.isDestroyed || text.composing || !(event.target instanceof Node) || !text.dom.contains(event.target) || !open()) return false;
    // As ProseMirror does it: the listeners (modules/documents/block-escape.ts), then the keys.
    text.someProp("handleDOMEvents", (on) => {
      const keydown: OmitThisParameter<NonNullable<typeof on.keydown>> | undefined = on.keydown;
      keydown?.(text, event);
    });
    return !!text.someProp("handleKeyDown", (handle) => {
      const keydown: OmitThisParameter<typeof handle> = handle;
      return keydown(text, event) || undefined;
    });
  });
}
