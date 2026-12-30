import { DEFAULT_LOCALE, isLocale, localeTag, translate, weekStart, type Locale } from "./i18n";

// The language tag for dates and numbers in the browser: the page's language
// (switching it reloads the page), the default language (DEFAULT_LOCALE)
// when the page names none. German – the source language, which needs no
// catalogue – on the server: modules compute texts with tr() when they load,
// before any catalogue could be there. Server components that render for
// readers pass their language explicitly.
export const PAGE_LOCALE: Locale =
  typeof document === "undefined" ? "de" : isLocale(document.documentElement.lang) ? document.documentElement.lang : DEFAULT_LOCALE;
export const LOCALE_TAG = localeTag(PAGE_LOCALE);
// The first column of calendars in the browser.
export const WEEK_START = weekStart(PAGE_LOCALE);
// For texts outside of components (tables, helpers) in the browser.
export const tr = (de: string, en: string) => translate(PAGE_LOCALE)(de, en);
// A time of day in 12 hours: "2:30 PM", and in the words of Korean and
// Chinese pages, where they go in front ("오후 2:30", "下午2:30", as Intl
// writes them elsewhere). Here because modules/shared/date-values.ts uses it
// and must not load the clock's modules (#1163).
export function twelveHours(hour: number, minutes: string, tag: string) {
  if (/^(ko|zh)\b/i.test(tag)) {
    const at = new Date(Date.UTC(2026, 0, 1, hour, Number(minutes) || 0));
    return new Intl.DateTimeFormat(tag, { hour: "numeric", minute: "2-digit", hourCycle: "h12", timeZone: "UTC" }).format(at);
  }
  return `${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
}
