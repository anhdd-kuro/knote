// Every colour of the app's own palettes has a name a screen reader can say,
// and no two swatches of one palette share it (#2024).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { colorName } from "../modules/shared/color-names";
import { iconColors } from "../modules/ui/icon-library";
import { HIGHLIGHTER_COLORS as INK_HIGHLIGHTERS, PEN_COLORS } from "../modules/notebooks/ink/presets";
import { fillColors, stickyColors, strokeColors } from "../modules/whiteboards/whiteboard-model";
import { HIGHLIGHTER_COLORS } from "../modules/whiteboards/whiteboard-pen";
import { cableColors } from "../modules/whiteboards/whiteboard-rack";
import { barColors } from "../modules/whiteboards/whiteboard-timeline";

const de = (german: string) => german;
const en = (_: string, english: string) => english;

// Palettes that live in a component: read from its source.
function inSource(file: string, name: string) {
  const source = readFileSync(file, "utf8");
  const from = source.indexOf(`const ${name} = [`);
  assert.ok(from >= 0, `${name} in ${file}`);
  return source.slice(from, source.indexOf("];", from)).match(/#[0-9a-f]{6}\b/gi)!;
}

const palettes = {
  covers: inSource("modules/home/ui/home-editor.tsx", "COLORS"),
  accents: inSource("modules/settings/ui/user/look-pickers.tsx", "SWATCHES"),
  icons: iconColors.map(([, color]) => color),
  pens: PEN_COLORS,
  "notebook highlighters": INK_HIGHLIGHTERS,
  "whiteboard highlighters": HIGHLIGHTER_COLORS,
  notes: stickyColors,
  lines: strokeColors,
  fills: fillColors,
  bars: barColors,
  cables: cableColors,
  devices: inSource("modules/whiteboards/ui/rack-panels.tsx", "DEVICE_SWATCHES"),
  "marks on pictures": inSource("modules/documents/ui/image-annotator.tsx", "COLORS"),
  sheets: inSource("modules/office/ui/sheet/toolbar.tsx", "COLOURS"),
  "sheet bars": inSource("modules/office/ui/sheet/rule-form.ts", "BARS"),
  slides: inSource("modules/office/ui/slides/tools.tsx", "STANDARD"),
};

for (const [palette, colors] of Object.entries(palettes))
  test(`${palette}: every colour has its own name`, () => {
    for (const t of [de, en]) {
      const names = colors.map((color) => colorName(color, t));
      assert.deepEqual(names.filter((name) => name.startsWith("#")), []);
      assert.equal(new Set(names).size, names.length, names.join(", "));
    }
  });

test("a colour somebody mixed keeps its code; upper case finds the name", () => {
  assert.equal(colorName("#123457", en), "#123457");
  assert.equal(colorName("#FFFFFF", en), "White");
});
