# i18n-keyless-react

Keyless i18n for React, React Native, Expo, Next.js, Remix, TanStack Start and Astro.
The source text is the key — no JSON files, no translation step.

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

**Using an AI coding agent?** Run `npx i18n-keyless-core init` once in the project (Node.js required): it copies this SDK's skill to `.claude/skills/` and `.agents/skills/`, where agents read it, and adds one line to `AGENTS.md` / `CLAUDE.md`. Run it again after an upgrade.

## Install

```bash
npm install i18n-keyless-react
```

## Quick start

**1. Initialise** (once, at the root of your app):

```js
import { init } from 'i18n-keyless-react';

init({
  API_KEY: '<YOUR_API_KEY>',
  storage: window.localStorage,
  languages: { primary: 'en', supported: ['en', 'fr', 'es'] },
});
```

**2. Translate:**

```jsx
import { I18nKeylessText } from 'i18n-keyless-react';

<h1><I18nKeylessText>Welcome to our app!</I18nKeylessText></h1>
```

**3. Switch language:**

```js
import { setCurrentLanguage } from 'i18n-keyless-react';
setCurrentLanguage('fr');
```

## Plurals, ordinals and genders

```jsx
<I18nKeylessText count={n}>{'{count} articles in your cart'}</I18nKeylessText>
<I18nKeylessText count={rank} ordinal>{'You are {count}th'}</I18nKeylessText>
<I18nKeylessText select={{ gender: user.gender }}>He is connected</I18nKeylessText>
```

The API writes one ICU message per language with the forms that language needs (two in
French, four in Russian, six in Arabic). The SDK resolves the right form with
`Intl.PluralRules`.

## Hooks

- `useTranslation(text, options?)` — reactive translation for a prop, placeholder or title.
- `useTranslation(options?)` — returns a reactive `t()` function for many strings.
- `useCurrentLanguage()` — the current language, and subscribes to changes.
- `useTranslationStatus(text, options?)` — `ready` / `pending` / `unavailable`.

## SSR

Works with Next.js, Remix, TanStack Start and Astro. Wrap the tree in
`<I18nKeylessProvider>` with the language and translations for the request. Full guide:
[docs.i18n-keyless.com/docs/guides/ssr](https://docs.i18n-keyless.com/docs/guides/ssr)

## Documentation

Full reference, namespaces, user-generated content, precompiled bundles:
[docs.i18n-keyless.com](https://docs.i18n-keyless.com)

The main README with every quick start:
[github.com/arnaudambro/i18n-keyless](https://github.com/arnaudambro/i18n-keyless)

## License

MIT
