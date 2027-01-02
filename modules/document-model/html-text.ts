// The plain text of editor HTML, cut verbatim out of modules/search/search-index.ts (which
// re-exports htmlText) so that page previews, the published page's description and the
// inbox sort read it without loading the search index.
import { clozeFilled } from "./study-cloze";

// Marks inside a word ("<strong>Pro</strong>jektmappe", "H<sub>2</sub>O")
// leave it whole; every other tag separates words.
const INLINE_TAG = /<\/?(?:a|b|i|u|s|em|strong|span|mark|sub|sup|code)(?:\s[^>]*)?>/gi;
// Clozes of flashcards in Anki's syntax ("{{c1::Zelle::Hinweis}}") count as the
// words they stand for ("Zelle", modules/study/study-cloze.ts); the editor's mark is a
// span and its text a word already.
export function htmlText(html: string) {
  return clozeFilled(markupText(html));
}
function markupText(html: string) {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(INLINE_TAG, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// The same text for people to read (preview cards, the document list): a dot
// between two blocks, unless the first ends with a mark of its own, so a
// heading and the text below it do not read as one sentence.
const BLOCK_END = /<\/(?:p|h[1-6]|li|blockquote|pre|td|th|figcaption|summary|dt|dd)>/gi;
const BLOCK = "\u001e";
export function excerptText(html: string) {
  return htmlText(html.replace(BLOCK_END, ` ${BLOCK} `))
    .split(BLOCK)
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((text, part) => (!text ? part : `${text}${/[.!?:;,…。！？：]["'”“’»)]?$/.test(text) ? " " : " · "}${part}`), "");
}
