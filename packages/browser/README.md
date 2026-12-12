# i18n-keyless-browser

Translate any web page without translation keys: the string you write is the key. No
framework required: this package is the base layer for Svelte, Alpine, htmx, jQuery,
plain HTML and legacy sites. It wraps [`i18n-keyless-core`](https://www.npmjs.com/package/i18n-keyless-core)
in a plain store, a DOM helper and one web component, `<i18n-t>`.

Get an API key at https://i18n-keyless.com/#get-api-key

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

## Quick start: one script tag

```html
<script async type="module" src="https://esm.sh/i18n-keyless-browser/auto"
        data-api-key="YOUR_API_KEY" data-primary="fr" data-supported="fr,en,es"></script>
<h1 data-i18n>Bonjour le monde</h1>
<p><i18n-t context="durée">8 heures</i18n-t></p>
<button onclick="i18nKeyless.setCurrentLanguage('en')">English</button>
```

That is all. On load the script reads its own `data-*` attributes, initializes the store,
translates every `data-i18n` element and every `<i18n-t>`, and exposes the JS API as
`window.i18nKeyless`. Translations are cached in `localStorage`.

### Script tag attributes

| Attribute | Config | Notes |
| --- | --- | --- |
| `data-api-key` | `API_KEY` | required |
| `data-primary` | `languages.primary` | required: the language the page is written in |
| `data-supported` | `languages.supported` | comma separated, the primary is always added |
| `data-lang` | `languages.initWithDefault` | language of the first visit |
| `data-fallback` | `languages.fallback` | when the requested language is not supported |
| `data-skip-language-hydration` | `languages.skipCurrentLanguageHydration` | ignore the stored language: the page decides (URL) |
| `data-api-url` | `API_URL` | self-hosted backend |
| `data-namespace` | `defaultNamespace` | project-wide namespace |
| `data-storage` | `storage` | `local` (default), `session` or `memory` |
| `data-debug` | `debug` | log every step |

`window.i18nKeyless` holds the whole JS API below, plus `ready`, a promise that resolves
once the store is hydrated.

The `async` attribute prevents the script from blocking page rendering if the CDN is slow.

The package is plain ESM and imports its dependency by name (`i18n-keyless-core`), so the
URL must come from a CDN that resolves bare specifiers (esm.sh, or unpkg with `?module`).

**For maximum reliability**, pin the exact version in the URL. The bare path
(`esm.sh/i18n-keyless-browser/auto`) re-resolves every 10 minutes and can time out when
esm.sh rebuilds the module. A pinned path gets an immutable cache:

```html
<script async type="module" src="https://esm.sh/i18n-keyless-browser@3.5.0/auto"
        data-api-key="YOUR_API_KEY" data-primary="fr" data-supported="fr,en,es"></script>
```

To serve the files yourself, add an import map before the script tag:

```html
<script type="importmap">
  { "imports": { "i18n-keyless-core": "/vendor/i18n-keyless-core/dist/index.js" } }
</script>
```

## JS API

```bash
npm install i18n-keyless-browser
```

```ts
import { init, getTranslation, setCurrentLanguage, subscribe, translateDom, defineI18nT } from "i18n-keyless-browser";

init({
  API_KEY: "YOUR_API_KEY",
  languages: { primary: "fr", supported: ["fr", "en", "es"] },
  // storage: window.localStorage (default), sessionStorage, or any getItem/setItem/removeItem object
});

defineI18nT();          // registers <i18n-t>
translateDom();         // binds every [data-i18n] element under document.body

const label = getTranslation("Votre email");            // cached translation, or the source
await setCurrentLanguage("en");                          // persists, refetches, notifies
const stop = subscribe((state) => console.log(state.currentLanguage));
```

| Function | What it does |
| --- | --- |
| `init(config)` | Same options as `i18n-keyless-react`. Hydrates from storage, fetches the current language, sends the usage report once. |
| `getTranslation(text, options)` | The cached translation, or `text` when it is not there yet (it is then requested). Records usage. Plain function: no subscription. |
| `resolveTranslation(text, options, state?)` | Same lookup, no side effect. For use inside a `subscribe` listener. |
| `getTranslationStatus(text, options)` | `"ready" \| "pending" \| "unavailable"`, no side effect, never requests. |
| `resolveTranslationStatus(text, options, state?)` | Same status, no side effect. For use inside a `subscribe` listener. |
| `watchTranslation(text, options, onText)` | Calls `onText(translated, lang, status)` now and on every change of the string OR the status. Returns the stop function. The building block for Svelte, Alpine, jQuery bindings. |
| `translateDom(root = document.body)` | Binds every `[data-i18n]` element under `root`. Returns the stop function. |
| `defineI18nT(name = "i18n-t")` | Registers the web component. |
| `setCurrentLanguage(lang)` / `getCurrentLanguage()` | Switch and read the language. |
| `getSupportedLanguages()` | The `supported` list, for a picker. |
| `subscribe(listener)` / `getState()` | The plain store. `listener(state, previous)`. |
| `clearI18nKeylessStorageAndStore()` | Wipes the cache. The device id stays. |

### The precompiled bundle (optional)

`init({ bundle: { manifest, load } })` ships the dictionaries exported at build time — the
MCP `export_bundle` tool, or `GET /translate/bundle` — with the page instead of fetching
them: `load: (namespace, lang) => import(\`./i18n-keyless/${namespace}/${lang}.json\`)`. A
`(namespace, lang)` the manifest covers is read from the file at boot and on a language
switch, with the bundle's cursor, instead of requested; the API is only called for a key the
bundle does not have and for the delta after it. Storage still wins when it holds something
newer in the same language. Programmatic `init` only: the `./auto` script-tag entry has no
way to pass a loader function through a `data-*` attribute.

## `<i18n-t>`

```html
<i18n-t>Bonjour</i18n-t>
<i18n-t context="durée" namespace="shop">8 heures</i18n-t>
```

The initial text content is the source (trimmed). Light DOM, no shadow root: your CSS
applies. The element subscribes on connect and unsubscribes on disconnect.

Attributes: `context`, `namespace`, `origin-language`, `unpersisted-namespace`, `debug`.
Properties, from JS: `replace` (an object) and `text` (the source).

```js
const el = document.querySelector("i18n-t");
el.replace = { "{name}": user.name };   // <i18n-t>Bonjour {name}</i18n-t>
```

The element reflects its translation status as `data-i18n-status="pending|ready|unavailable"`,
so CSS can style it while a translate-on-miss is in flight:

```css
i18n-t[data-i18n-status="pending"] { opacity: 0.5; }
```

## `data-i18n`

```html
<h1 data-i18n>Bonjour</h1>
<span data-i18n data-i18n-context="durée" data-i18n-namespace="shop">8 heures</span>
<span data-i18n="Bonjour">Hello (already rendered by the server)</span>
```

The source is the value of `data-i18n` when it is not empty, else the element's text. The
whole text content of the element is replaced by the translation. Other attributes:
`data-i18n-context`, `data-i18n-namespace`, `data-i18n-origin-language`,
`data-i18n-unpersisted-namespace`, `data-i18n-debug`. Content added later needs a new
`translateDom(newNode)` call; calling it twice on the same element is safe.

`translateDom()` writes `data-i18n-status="pending|ready|unavailable"` on each element it
binds, kept in sync the same way the text is.

## Per-translation options

Same as the React package: `context`, `replace`, `namespace`, `unpersistedNamespace`,
`forceTemporary`, `originLanguage`, `count` / `ordinal` (attributes on `<i18n-t>`),
`select` (a property, like `replace`), `debug`. See the
[main README](https://github.com/arnaudambro/i18n-keyless#readme) for the details.

## Languages

`AVAILABLE_LANGS`, the `Lang` type, `resolveLang` and `toAppStoreLocale` are re-exported
from `i18n-keyless-core`.

```ts
import { AVAILABLE_LANGS, resolveLang } from "i18n-keyless-browser";
setCurrentLanguage(resolveLang(navigator.language, { supported: ["fr", "en"], fallback: "en" }));
```

## Example

[`examples/browser`](https://github.com/arnaudambro/i18n-keyless/tree/main/examples/browser):
one HTML file, the auto entry, an offline mock backend.

## Docs

https://docs.i18n-keyless.com
