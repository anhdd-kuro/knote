// The arrow keys of groups of radio and tab buttons (modules/ui/ui/choice-keys.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeyboardEvent as ReactKey } from "react";
import { Window } from "happy-dom";
import { choiceKeys, focusKeys, gridKeys, tabStop } from "../modules/ui/ui/choice-keys";

const win = new Window();
Object.assign(globalThis, { document: win.document, HTMLElement: win.HTMLElement, KeyboardEvent: win.KeyboardEvent, getComputedStyle: win.getComputedStyle.bind(win) });

function row(html: string) {
  win.document.body.innerHTML = `<div id="row">${html}</div>`;
  const element = document.getElementById("row")!;
  const clicked: string[] = [];
  element.addEventListener("click", (event) => {
    assert.ok(event.target instanceof HTMLElement);
    clicked.push(event.target.id);
  });
  const press = (handler: (event: ReactKey<HTMLElement>) => void, key: string) => {
    let prevented = false;
    let stopped = false;
    const nativeEvent = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
    handler({
      nativeEvent, key, detail: 0, view: { document, styleMedia: { type: "screen", matchMedium: () => false } }, currentTarget: element, target: element, type: nativeEvent.type,
      altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false,
      charCode: 0, code: "", keyCode: 0, locale: "", location: 0, which: 0,
      bubbles: true, cancelable: true, defaultPrevented: false, eventPhase: 0, isTrusted: false,
      timeStamp: nativeEvent.timeStamp, persist() {}, getModifierState: () => false,
      isDefaultPrevented: () => prevented, isPropagationStopped: () => stopped,
      preventDefault() { prevented = true; }, stopPropagation() { stopped = true; },
    });
    return { taken: prevented && stopped, at: win.document.activeElement?.id };
  };
  const focus = (id: string) => document.getElementById(id)!.focus();
  return { press, focus, clicked };
}
const radios = `<button id="a" role="radio" aria-checked="true"></button><button id="b" role="radio" disabled></button><button id="c" role="radio" aria-checked="false"></button>`;

test("arrows, Home and End move past what is off, choose, and stay in the row", () => {
  const { press, focus, clicked } = row(radios);
  focus("a");
  assert.deepEqual(press(choiceKeys, "ArrowRight"), { taken: true, at: "c" });
  assert.deepEqual(clicked, ["c"]);
  assert.deepEqual(press(choiceKeys, "ArrowDown"), { taken: true, at: "a" });
  assert.deepEqual(clicked, ["c"], "the chosen one is not pressed again, which could clear it");
  assert.deepEqual(press(choiceKeys, "End"), { taken: true, at: "c" });
  assert.deepEqual(press(choiceKeys, "x"), { taken: false, at: "c" });
});

test("focusKeys only moves the focus", () => {
  const { press, focus, clicked } = row(radios);
  focus("a");
  assert.equal(press(focusKeys, "ArrowRight").at, "c");
  assert.deepEqual(clicked, []);
});

test("native radios of one group move without being chosen, where choosing saves", () => {
  const { press, focus, clicked } = row(`<input type="radio" name="g" id="a" checked><input type="radio" name="g" id="b">`);
  focus("a");
  assert.deepEqual(press(focusKeys, "ArrowDown"), { taken: true, at: "b" });
  assert.deepEqual(clicked, []);
});

test("a grid of buttons: Right and End move, nothing is chosen", () => {
  const { press, focus, clicked } = row(`<button id="a"></button><button id="b"></button><button id="c"></button>`);
  focus("a");
  assert.equal(press(gridKeys, "ArrowRight").at, "b");
  assert.equal(press(gridKeys, "End").at, "c");
  assert.deepEqual(clicked, []);
});

test("the chosen option is the Tab stop, the first while none is chosen", () => {
  assert.deepEqual([0, 1, 2].map((i) => tabStop(i, 1)), [-1, 0, -1]);
  assert.deepEqual([0, 1, 2].map((i) => tabStop(i, -1)), [0, -1, -1]);
});

test("options of a group inside the row are left to that group", () => {
  const { press, focus } = row(`<button id="a" role="radio"></button><div role="radiogroup"><button id="x" role="radio"></button></div><button id="c" role="radio"></button>`);
  focus("a");
  assert.equal(press(focusKeys, "ArrowRight").at, "c");
  focus("x");
  assert.deepEqual(press(focusKeys, "ArrowRight"), { taken: false, at: "x" });
});
