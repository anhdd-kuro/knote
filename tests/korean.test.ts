// Korean (ko) as an interface language (#1919): who gets it, dates and the
// week, the AI's language, its place in searches and lists, and Enter while
// Hangul is being composed.
import { z } from "zod";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { LANGUAGES, LOCALES, aiLocale, decimalComma, docsLanguage, isLocale, localeTag, pickLocale, shortWeekdays, textLocale, translate, weekStart } from "../modules/i18n/i18n";
import { registerCatalog } from "../modules/i18n/i18n-catalogs";
import { SERVER_CATALOGS, ensureCatalog } from "../modules/i18n/i18n-catalogs-server";
import { WRITE_LANGUAGES, defaultTranslateTarget, guessLanguage, summaryLanguage } from "../modules/shared/prompts";
import { contentReferenceFor } from "../modules/ai/content-references";
import { questionTerms } from "../modules/shared/chunks";
import { formatDate } from "../modules/workflows/placeholders";
import { doneRule, guessDueField, isDoneWord } from "../modules/database-model/database-settings-schema";
import { exportFileName } from "../modules/chat/chat-settings";
import { yesNoWord } from "../modules/shared/checkbox-words";
import { looksLikeFileName } from "../modules/document-model/title-hint";
import { rankCommands, type SlashCommand } from "../modules/editor-kit/slash-commands";
import { fontStack } from "../modules/appearance/theme-fonts";
import { installComposingEnter } from "../modules/ui/composing-enter";
import { BUILTINS, placeholderTarget } from "../modules/database-model/record-placeholders";
import { builtinToken } from "../modules/workflows/automation-placeholders";
import { journalDayQuery } from "../modules/shared/journal-links";
import { tagColorForName } from "../modules/document-model/tag-look";
import { isDatabaseOnlyTypeQuery } from "../modules/shared/page-properties";
import { plainQuestion } from "../modules/ai/plan-shared";
import { asksForPageList } from "../modules/ai/link-candidates";
import { guessFieldMap } from "../modules/ai/results-core";
import { stripQuoted } from "../modules/capture/requester-mail";
import { headingLevel } from "../modules/files/pages-reader";
import type { Field } from "../modules/shared/types";

const TEXT = "내일 팀과 만나서 계획을 이야기하지만 아직 모든 준비가 끝나지 않았습니다.";

// The fork does not offer Korean (LOCALES: ja, en, en-US); its catalogue
// stays, and the matching is checked with it switched on for tests.
test("every Korean browser gets Korean; a choice made before stays", async () => {
  const saved = process.env.NEXT_PUBLIC_FLOWPLAN_TEST_LOCALES;
  try {
    process.env.NEXT_PUBLIC_FLOWPLAN_TEST_LOCALES = "";
    assert.ok(!LOCALES.includes("ko") && !isLocale("ko"));
    assert.equal(pickLocale(undefined, "ko-KR"), "ja");
    process.env.NEXT_PUBLIC_FLOWPLAN_TEST_LOCALES = "ko";
    assert.ok(isLocale("ko"));
    assert.deepEqual({ ...LANGUAGES.ko }, { name: "한국어", tag: "ko-KR", flag: "🇰🇷" });
    for (const header of ["ko", "ko-KR", "ko-kr", "ko_KR", "ko-KP", "ko-KR,ko;q=0.9,en-US;q=0.8", "en;q=0.5,ko"]) assert.equal(pickLocale(undefined, header), "ko", header);
    assert.equal(pickLocale("en", "ko-KR"), "en");
    assert.equal(pickLocale("ko", "de-DE"), "ko");
    assert.equal(textLocale("ko"), "ko");
    assert.equal(docsLanguage("ko"), "en");
    assert.ok(SERVER_CATALOGS.includes("ko"));
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_FLOWPLAN_TEST_LOCALES;
    else process.env.NEXT_PUBLIC_FLOWPLAN_TEST_LOCALES = saved;
  }
});

test("dates, numbers and the start of the week are Korean", () => {
  assert.equal(localeTag("ko"), "ko-KR");
  assert.equal(weekStart("ko"), "sunday");
  assert.ok(!decimalComma("ko"));
  assert.deepEqual(shortWeekdays("ko-KR"), ["월", "화", "수", "목", "금", "토", "일"]);
  assert.equal(new Date(Date.UTC(2026, 9, 15)).toLocaleDateString(localeTag("ko"), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }), "2026년 10월 15일");
  assert.equal(formatDate("2026-12-11", "MMMM", "ko", "UTC"), "12월");
});

test("AI features answer in Korean; Hangul is recognised, also with some Hanja and English in it", () => {
  assert.equal(aiLocale("ko"), "ko");
  assert.equal(guessLanguage(TEXT), "ko");
  assert.equal(guessLanguage("大韓民國 정부가 새로운 AI 정책을 발표했습니다. Flowplan 팀도 회의에 참석합니다."), "ko");
  assert.equal(guessLanguage("我们明天和团队见面，讨论计划，但还没有全部准备好。"), "zh");
  assert.equal(summaryLanguage(TEXT, "de"), "ko");
  assert.equal(defaultTranslateTarget(TEXT, "ko"), "en");
  assert.equal(defaultTranslateTarget("The team meets tomorrow and we talk about the plan.", "ko"), "ko");
  assert.ok(WRITE_LANGUAGES.some(([code]) => code === "ko"));
  assert.equal(contentReferenceFor("내용"), "내용");
});

test("its own catalogue with the same texts as every other", async () => {
  const read = (code: string) => z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(new URL(`../locales/${code}.json`, import.meta.url), "utf8")));
  assert.deepEqual(Object.keys(read("ko")), Object.keys(read("en")));
  const loaded = await ensureCatalog("ko");
  assert.ok(loaded);
  assert.equal(await ensureCatalog("ko-KR"), loaded);
  registerCatalog("ko", { ...loaded, "Sign in": "로그인" });
  assert.equal(translate("ko")("Anmelden", "Sign in"), "로그인");
  registerCatalog("ko", loaded);
});

test("Korean words that mean something to Flowplan", () => {
  const status = { id: "s", name: "상태", type: "select", options: ["할 일", "진행 중", "완료"] } satisfies Field;
  assert.deepEqual(doneRule([status], undefined)?.values, ["완료"]);
  assert.equal(doneRule([{ id: "c", name: "완료", type: "checkbox" } satisfies Field], undefined)?.field.id, "c");
  assert.ok(!isDoneWord("미완료") && isDoneWord("완료됨") && isDoneWord(" 완료 ".normalize("NFD")));
  // "미완료" (not done) is no done checkbox.
  assert.equal(doneRule([{ id: "c", name: "미완료", type: "checkbox" } satisfies Field], undefined), null);
  for (const name of ["마감일", "마감", "기한", "제출 기한", "마감일".normalize("NFD")])
    assert.equal(guessDueField([{ id: "a", name: "시작일", type: "date" }, { id: "b", name, type: "date" }])?.name, name, name);
  assert.equal(guessDueField([{ id: "a", name: "시작일", type: "date" }]), undefined);
  assert.deepEqual([yesNoWord("예"), yesNoWord("아니요")], [true, false]);
  assert.ok(looksLikeFileName("제목 없음") && looksLikeFileName("새 페이지 2") && !looksLikeFileName("회의록"));
});

test("names of properties, tags and placeholders are recognised in Korean", () => {
  const people = [{ id: "a", name: "작성", type: "person" }, { id: "b", name: "담당자", type: "person" }];
  const dates = [{ id: "s", name: "시작일", type: "date" }, { id: "d", name: "마감일", type: "date" }];
  assert.deepEqual(guessFieldMap([...people, ...dates], "tasks"), { assignee: "b", due: "d" });
  assert.deepEqual(["파란색", "빨강", "녹색", "회색", "회의"].map(tagColorForName), ["blue", "red", "green", "gray", null]);
  for (const word of ["수식", "수식 필드"]) assert.ok(isDatabaseOnlyTypeQuery(word), word);
  for (const word of ["날짜", "관계형", "롤업"]) assert.ok(!isDatabaseOnlyTypeQuery(word), word);
  // Every built-in placeholder by its Korean name; a property of that name wins.
  for (const { key, token } of BUILTINS) {
    assert.deepEqual(placeholderTarget(token.ko, []), { builtin: key }, token.ko);
    assert.equal(builtinToken(key, [], "ko"), `{{${token.ko}}}`);
  }
  assert.deepEqual(placeholderTarget("오늘", []), { builtin: "today" });
  const field = { id: "x", name: "제목", type: "text" } satisfies Field;
  assert.deepEqual(placeholderTarget("제목", [field]), { field });
  assert.deepEqual(journalDayQuery("@오늘", "2026-12-29", "2026-12-28"), { label: "today", date: "2026-12-29" });
  assert.deepEqual(journalDayQuery("어제", "2026-12-29", "2026-12-28"), { label: "yesterday", date: "2026-12-28" });
});

test("Korean requests to the AI: a question, a change, a list of pages", () => {
  for (const text of ["마감일이 언제인가요", "이 페이지를 요약해 주세요", "예산이 얼마나 남았습니까", "프로젝트가 왜 늦어졌는지 설명해줘"]) assert.ok(plainQuestion(text), text);
  for (const text of ["회의록 페이지를 만들어 주세요", "제목을 바꿔 줘", "완료된 작업을 휴지통으로 이동해 주세요"]) assert.ok(!plainQuestion(text), text);
  assert.ok(asksForPageList("도커에 관한 모든 페이지를 링크와 함께 보여 주세요"));
  assert.ok(!asksForPageList("회의를 요약해 주세요"));
});

test("Korean mail programs' quoted text and Pages' heading styles", () => {
  assert.deepEqual(stripQuoted("네, 좋습니다.\n\n2026년 12월 28일 (월) 오후 3:05, 김안나 <anna@example.org>님이 작성:\n\n> 내일 어떠세요?"), { reply: "네, 좋습니다.", quoted: true });
  assert.equal(stripQuoted("확인했습니다.\n\n보낸 사람: 김안나\n보낸 날짜: 2026년 12월 28일\n제목: 회의\n\n안녕하세요").reply, "확인했습니다.");
  // No header, just text.
  assert.equal(stripQuoted("다음 할 일, 보고서 작성:\n목차부터 시작합니다.").quoted, false);
  assert.equal(headingLevel([{ name: "제목 2", ident: "" }]), 2);
});

test("search finds Hangul: words without their particles, commands while a syllable is still being typed", () => {
  assert.deepEqual(questionTerms("청구서는 어디 있나요"), ["청구서"]);
  const command = (name: string): SlashCommand => ({ name, keywords: [], description: "" });
  const commands = [command("표"), command("제목 1"), command("글머리 기호 목록")];
  // "젬" on the way to "제목", "그" on the way to "글".
  assert.equal(rankCommands(commands, "젬")[0]?.name, "제목 1");
  assert.equal(rankCommands(commands, "ㅈ")[0]?.name, "제목 1");
  assert.equal(rankCommands(commands, "그")[0]?.name, "글머리 기호 목록");
  assert.deepEqual(["하늘", "가방", "나무", "각도"].sort((a, b) => a.localeCompare(b, localeTag("ko"))), ["가방", "각도", "나무", "하늘"]);
});

test("file names keep whole syllables", () => {
  assert.equal(exportFileName("회의 채널", "md", Date.UTC(2026, 0, 2)), "회의-채널-2026-01-02.md");
});

test("type and line breaks: Hangul faces after the Chinese ones, lines break between words", () => {
  const css = readFileSync("app/globals.css", "utf8");
  for (const stack of [fontStack("ui", "instrument-sans")!, fontStack("ui", "system")!, /--font-ui: ([^;]+);/.exec(css)![1]])
    assert.match(stack.replace(/\s+/g, " "), /"Noto Sans SC", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif/);
  assert.match(css, /:where\(:root:lang\(ko\)\) :where\(p, [^)]+\) \{\s*word-break: keep-all;/);
});

test("Enter that ends a composition reaches no field's handler, the next one does", (t) => {
  const win = new Window();
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  t.after(async () => {
    Reflect.deleteProperty(globalThis, "window");
    await win.happyDOM.close();
  });
  const uninstall = installComposingEnter();
  const press = (tag: string, key: string, isComposing: boolean) => {
    const field = win.document.createElement(tag);
    win.document.body.append(field);
    let reached = 0;
    field.addEventListener("keydown", () => reached++);
    const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, "isComposing", { value: isComposing });
    field.dispatchEvent(event);
    assert.ok(!event.defaultPrevented, "the browser ends the composition as always");
    return reached;
  };
  for (const tag of ["input", "textarea"]) {
    assert.equal(press(tag, "Enter", true), 0, tag);
    assert.equal(press(tag, "Enter", false), 1, tag);
    assert.equal(press(tag, "ㅎ", true), 1, tag);
  }
  // Editors handle their own compositions.
  assert.equal(press("div", "Enter", true), 1);
  uninstall();
  assert.equal(press("input", "Enter", true), 1);
  assert.match(readFileSync("src/routes/__root.tsx", "utf8"), /<ComposingEnter \/>/);
});
