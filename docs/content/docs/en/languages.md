---
keywords: language, translation, Japanese, 日本語, English, English (US), help translate, translate.flowplan.org, community, time format, 24-hour clock, 12-hour clock, AM/PM
new: help-translate 2026-11-17
---

# Languages and translations

K-Note is available in {{facts.languages|word}} languages: **Japanese** (日本語) **and English**. English is British English, and there is also **English (US)**: weeks starting on Sunday and the interface in [American spelling](#english-british-or-american). Japanese is the default.

> [!TIP]
> Help bring Flowplan to your language: at [translate.flowplan.org](https://translate.flowplan.org) you translate right in the browser, signed in with GitHub – [here’s how](#help-translate).

## Choosing a language

K-Note follows your browser's language; browsers set to any other language get Japanese. Under **Settings → Appearance & language → Language** you pick 日本語 🇯🇵, English 🇬🇧 or English (US) 🇺🇸 from the list – it then applies on all devices, also to e-mails and push notifications; **Automatic (follows the browser)** undoes the choice and picks English (US) for browsers set to US English (`en-US`), English for other English browsers and Japanese for all others. On the sign-in page the small button in the footer (e.g. **🇯🇵 JA**) opens a menu with these languages. {since=0.15.0}

Numbers follow the language (Japanese `ja-JP`, English `en-GB`, English (US) `en-US`). {since=0.15.0} Calendars start the week on Sunday in English (US) and on Monday in Japanese and English – unless the view sets its own week start.

### Time format: 24 or 12 hours {since=0.14.0}

Under **Settings → Appearance & language → Time format** you can see the format used in all languages, `YYYY-MM-DD HH:mm`. Times use the **24-hour clock** (“21:05”).

For a date property in a database, choose **12 hours** to show a time such as “9:05 PM” instead. {since=0.16.0}

{since=0.18.0} [Mail](/mail-client) shows times in your format as well.

What you create yourself – pages, databases, properties – stays in the language it was made in. Templates and example content exist in German and English; Japanese accounts get the English ones. What new [office files](/office-editing) can start with (a letter, an invoice, a pitch and so on) comes in every language. {since=0.17.0} {since=0.15.0}

### English: British or American {since=0.17.0}

**English** is British throughout, **English (US)** American throughout:

| | English | English (US) |
| --- | --- | --- |
| Spelling | colour, favourite, centre, licence, cancelled | color, favorite, center, license, canceled |
| Endings | customise, organise, summarise | customize, organize, summarize |
| Words | tick off, on holiday | check off, on vacation |
| Week start | Monday | Sunday |

This covers the interface, e-mails, push notifications, messages from the server, “What's new” and the templates that come with K-Note. What you write yourself stays as it is. This documentation names the British labels.

## Help translate

At **[translate.flowplan.org](https://translate.flowplan.org)** the community translates the upstream project Flowplan right in the browser – no Git, no tools of your own, no need to touch the catalogues. It covers the texts of the web app, the app for iPhone, iPad and Android (with widgets, Siri commands and the app store texts) and the desktop app. Today that means **French**, **Simplified Chinese**, **Russian**, **Polish**, **Portuguese** (Portugal and Brazil), **Spanish**, **Hindi**, **Traditional Chinese** and, for the web app, **Korean** {since=0.17.1}; German and English are the originals and are only shown there. The tool is free, without tracking and open source ([flowplan-translate on GitHub](https://github.com/yannicschuller/flowplan-translate)).

::: steps

1. Sign in at [translate.flowplan.org](https://translate.flowplan.org) with **GitHub**. Browsing and reading need no account.
2. Pick a **part** (e.g. the web app or the App Store texts) and a **language**.
3. Translate texts or improve existing translations. Next to the English original you see the German text and the terms from the glossary; the tool checks placeholders such as `{0}` and length limits as you type.
4. A reviewer (the maintainer) reviews your suggestions. Accepted translations go to Flowplan's repositories as a **pull request** and reach the apps with the next version.

:::

Translators are credited as **co-authors** in the pull request and the commit – so your contributions show up on your GitHub profile, too.

Missing a language? Ask for it in a [GitHub issue](https://github.com/yannicschuller/flowplan/issues/new/choose) – further languages are added on request.

## How translation works

German and English sit side by side in the code. Every further language is a **catalogue** in the app's `locales/` folder that maps the English text to its translation:

```json
{
  "Sign in": "Se connecter",
  "{0} commented on “{1}”": "{0} a commenté « {1} »"
}
```

- `locales/en.json` lists every text of the app (more than 3,500) and is the source for translation tools. It is generated, not edited by hand.
- `{0}`, `{1}` … stand for values such as names or numbers. They have to appear in the translation; their order may change.
- An empty or missing entry shows the English text – so a language can grow step by step, and new texts in the app never break anything.

## Adding a language

> [!TIP]
> These steps are for developers who add a language in the app's code. To improve an existing language, [translate.flowplan.org](#help-translate) is the easier way – and you ask for a new language with an issue.

::: steps

1. Create the catalogue, e.g. for Italian:

   ```sh
   npm run i18n -- --add it
   ```

   This creates `locales/it.json` with every text and empty translations.
2. Translate – by hand or with a tool such as Weblate, Crowdin, POEditor or Lokalise (format “JSON key-value” or “i18next JSON”, source file `locales/en.json`). Machine translation (e.g. DeepL) works as a draft; please keep placeholders and HTML tags unchanged.
3. Register the language: in `modules/i18n/i18n.ts` under `LANGUAGES` with its name and date format (`it: { name: "Italiano", tag: "it-IT" }`), and import the catalogue in `modules/i18n/i18n-catalogs.ts`. To offer it in the language menu, also add it to `LOCALES` in `modules/i18n/i18n.ts`. {since=0.15.0}
4. Check:

   ```sh
   npm run i18n -- --check            # progress and wrong placeholders
   npm run i18n -- --check --missing  # what is still missing, with the place in the code
   ```

:::

The language then appears in the choice on the sign-in page and in the profile, and browsers in that language get it automatically.

## Keeping catalogues up to date

After texts change in the code, `npm run i18n` collects all texts again: new ones are added empty to every catalogue, unused ones drop out, existing translations stay. The tests only report missing translations; wrong placeholders make them fail.

In the code, texts are `t("Deutsch", "English")` in components, `tr()` outside of them and `ct()` for content the server creates. Tables of text pairs get a marker so `npm run i18n` finds them, e.g. `// i18n-table: 1` for `[German, English]` pairs.

## Text recognition

Text recognition for scanned PDFs and images is separate: it reads German and English, French with `FLOWPLAN_OCR_LANGS=fra,eng`, Chinese (Simplified) with `FLOWPLAN_OCR_LANGS=chi_sim,eng` and Korean with `FLOWPLAN_OCR_LANGS=kor,eng` {since=0.17.1} (see [Configuration](/configuration)).
