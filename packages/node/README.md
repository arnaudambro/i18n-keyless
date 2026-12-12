# i18n-keyless-node

Keyless i18n for Node.js backends — emails, cron jobs, push notifications, API routes.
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
npm install i18n-keyless-node
```

## Quick start

**1. Initialise** (once, at startup):

```js
import { init } from 'i18n-keyless-node';

await init({
  API_KEY: '<YOUR_API_KEY>',
  languages: { primary: 'en', supported: ['en', 'fr', 'es'] },
});
```

**2. Translate:**

```js
import { awaitForTranslationOrThrow } from 'i18n-keyless-node';

const greeting = await awaitForTranslationOrThrow('Hello world', 'fr');
// → "Bonjour le monde"
```

In a request handler, prefer the fallback variant — it never rejects:

```js
import { awaitForTranslationOrFallbackToOriginal } from 'i18n-keyless-node';

const text = await awaitForTranslationOrFallbackToOriginal('Hello world', lang);
// falls back to "Hello world" on failure; the failure is logged
```

**Always `await`** both functions — even the fallback one — to avoid 429 rate limiting.

## Namespaces

`init` loads `defaultNamespace`. Any other namespace (`product-42`, `ugc-user-7`, …) is
loaded lazily, one language at a time: its first miss in a language downloads that
dictionary once (`GET /translate/<lang>?namespace=…`), and later calls are served from
memory. Only a string the API does not have yet POSTs.

```ts
await init({ API_KEY, languages, defaultNamespace: 'server', maxNamespaces: 1000 });

// optional: warm a namespace before a burst of calls
await loadNamespace('product-42', ['en', 'es']);

const [title, size] = await Promise.all([
  awaitForTranslationOrFallbackToOriginal('Chaussure de course', lang, { namespace: 'product-42' }),
  awaitForTranslationOrFallbackToOriginal('Taille', lang, { namespace: 'product-42' }),
]);
```

`maxNamespaces` (default `1000`) bounds the memory: past it, the least recently used
namespace is dropped and downloaded again at its next miss.

## Plurals, ordinals and genders

```js
await awaitForTranslationOrThrow('{count} items', 'fr', { count: 3 });
await awaitForTranslationOrThrow('You are {count}th', 'fr', { count: rank, ordinal: true });
await awaitForTranslationOrThrow('They are connected', 'fr', { select: { gender: 'female' } });
```

The API writes one ICU message per language with the forms that language needs. The SDK
resolves the right form with `Intl.PluralRules`.

## Context and replace

```js
await awaitForTranslationOrThrow('Back', 'es', { context: 'navigation button' });
await awaitForTranslationOrThrow('Hello {name}', 'fr', { replace: { '{name}': user.name } });
```

## Documentation

Full reference, namespaces, user-generated content, precompiled bundles:
[docs.i18n-keyless.com](https://docs.i18n-keyless.com)

The main README with every quick start:
[github.com/arnaudambro/i18n-keyless](https://github.com/arnaudambro/i18n-keyless)

## License

MIT
