import type { Page } from "@playwright/test";

// A stand-in for the on-screen keyboard of iOS, which Chromium cannot open:
// the layout keeps its height, the visual viewport shrinks and moves.
type KeyboardViewport = { height: number | null; offsetTop: number };

export async function fakeIosKeyboard(page: Page) {
  await page.addInitScript(() => {
    const real = window.visualViewport;
    if (!real) return;
    const target = new EventTarget();
    const state: KeyboardViewport = { height: null, offsetTop: 0 };
    const fake = Object.defineProperties(target, {
      height: { get: () => state.height ?? real.height },
      offsetTop: { get: () => state.offsetTop },
      pageTop: { get: () => window.scrollY + state.offsetTop },
      width: { get: () => real.width },
      offsetLeft: { get: () => real.offsetLeft },
      pageLeft: { get: () => real.pageLeft },
      scale: { get: () => real.scale },
    });
    real.addEventListener("resize", () => target.dispatchEvent(new Event("resize")));
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fake });
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight") ?? Object.getOwnPropertyDescriptor(Window.prototype, "innerHeight");
    const fullHeight = () => (innerHeight?.get ? innerHeight.get.call(window) : document.documentElement.clientHeight);
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => fullHeight() - (state.height === null ? 0 : state.offsetTop) });
    const w: Window & { __keyboard?: (height: number, offsetTop?: number) => void } = window;
    w.__keyboard = (height, offsetTop = 0) => {
      state.height = height ? fullHeight() - height : null;
      state.offsetTop = height ? offsetTop : 0;
      target.dispatchEvent(new Event("resize"));
      target.dispatchEvent(new Event("scroll"));
    };
  });
}
export const keyboard = (page: Page, height: number, offsetTop = 0) =>
  page.evaluate(([h, o]) => {
    const w: Window & { __keyboard?: (h: number, o: number) => void } = window;
    if (w.__keyboard === undefined) throw new Error("Missing __keyboard");
    return w.__keyboard(h, o);
  }, [height, offsetTop] as const);
