# i18n-keyless-core

The shared engine behind every i18n-keyless SDK. The source text is the key — no JSON
files, no translation keys.

Unless you are building a custom integration, you probably want one of the
framework-specific packages instead:

| Package | For |
| --- | --- |
| [`i18n-keyless-react`](https://www.npmjs.com/package/i18n-keyless-react) | React, React Native, Expo, Next.js, Remix, TanStack Start, Astro |
| [`i18n-keyless-node`](https://www.npmjs.com/package/i18n-keyless-node) | Node.js backends (emails, cron, push, API routes) |
| [`i18n-keyless-vue`](https://www.npmjs.com/package/i18n-keyless-vue) | Vue 3, Nuxt |
| [`i18n-keyless-angular`](https://www.npmjs.com/package/i18n-keyless-angular) | Angular 17+ |
| [`i18n-keyless-browser`](https://www.npmjs.com/package/i18n-keyless-browser) | Plain HTML, Svelte, Alpine, htmx, jQuery |

**Key features:**

<!-- fact:key-features -->
- **No keys, no translation files**: the source string is the key. Wrap it, and the AI translates it at runtime into any of 48 languages.
- **Offline first launch**: ship the translations inside the app. Export them with `GET /translate/bundle` or the MCP tool `export_bundle`, commit the JSON files, pass them to the SDK at init (`bundle`, or the bundle option of a port).
- **User-generated content**: translate text your users write, at runtime, with `originLanguage`.
- **Human review**: a manual override that the AI never rewrites (dashboard, or the MCP tool `override_translation`), and a per-cell "reviewed" mark in the dashboard.
- **Self-hosting**: the same Docker image as the hosted service, free, with your own AI key.
- **MCP server**: AI agents read and edit the translations through OAuth.
<!-- /fact -->

<!-- fact:pricing-short -->
**Price**: hosted, per project and per month, by monthly active users (MAU): €4 / month up to
1,000 MAU, €9 / month up to 5,000 MAU, €29 / month up to 50,000 MAU, €99 / month up to 500,000
MAU; more than 500,000: contact us. Prices exclude VAT. Billed monthly, no yearly plan, no free
hosted plan, no lifetime offer. Self-hosted: free (same Docker image, unlimited projects, your
own AI key), donations optional. Every option has every feature, unlimited strings, all 48
languages and unlimited seats. Full list: https://i18n-keyless.com/pricing
<!-- /fact -->

**Using an AI coding agent?** Run `npx i18n-keyless-core init` once in the project (add `--sdk <name>` if it is not detected): it copies the skill of your SDK to `.claude/skills/` and `.agents/skills/` and adds one line to `AGENTS.md` / `CLAUDE.md`. Run it again after an upgrade; `--check` exits 1 when the copies are stale.

## Install

```bash
npm install i18n-keyless-core
```

## What it provides

- `init()` — initialise the translation store with your API key and languages.
- `getTranslation(text, options?)` — synchronous lookup from the store.
- `setCurrentLanguage(lang)` — switch the active language.
- `resolveLang(tag, options?)` — map any BCP-47 tag to a language you ship.
- `toAppStoreLocale(lang)` — map a language code to its App Store Connect slot.
- Language constants and types shared by every SDK.

## Plurals, ordinals and genders

Pass `count` for plurals, `ordinal` for ranks, `select` for closed sets (gender, role).
The API writes one ICU message per language; the SDK resolves it with `Intl.PluralRules`.

```js
getTranslation('{count} items', { count: 3 });
getTranslation('You are {count}th', { count: rank, ordinal: true });
getTranslation('They are connected', { select: { gender: 'female' } });
```

## Documentation

Full documentation, quick starts for every framework, and the wire protocol:
[docs.i18n-keyless.com](https://docs.i18n-keyless.com)

The main README with all quick starts:
[github.com/arnaudambro/i18n-keyless](https://github.com/arnaudambro/i18n-keyless)

## License

MIT
