import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
// Own file: the OCR worker loads its languages once per process.
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-ocr-korean-"));
process.env.FLOWPLAN_OCR_LANGS = "kor,eng";
const { ocrImage, stopOcr } = await import("../modules/files/ocr");
after(() => stopOcr());

test("Korean scans are recognised with their words in one piece (#1919)", async () => {
  // Without preserve_interword_spaces: "2026 년 3 월", "서 울 특별시".
  const text = await ocrImage(readFileSync("tests/fixtures/scan-ko.png"));
  assert.match(text, /청구서 번호 4711/);
  assert.match(text, /2026년 3월 15일 회의록/);
  assert.match(text, /서울특별시 강남구 프로젝트 예산 검토/);
});

test("the build ships the Korean data", () => {
  const config = readFileSync("scripts/package-start.mjs", "utf8");
  const data = "node_modules/@tesseract.js-data/kor/4.0.0/kor.traineddata.gz";
  const globs = config.matchAll(/"(node_modules\/@tesseract\.js-data\/[^"]+)"/g);
  assert.ok([...globs].some(([, glob]) => matchesGlob(data, glob)), `${data} is in the build`);
});
