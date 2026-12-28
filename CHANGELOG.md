# Changelog

All notable changes to i18n-keyless are documented here. The npm packages
(`i18n-keyless-core`, `i18n-keyless-react`, `i18n-keyless-node`, `i18n-keyless-vue`,
`i18n-keyless-angular`, `i18n-keyless-browser`) and the ports (`i18n-keyless/laravel`,
`i18n-keyless-rails`, `i18n_keyless` for Flutter, `i18n-keyless` on PyPI, the Go module,
`I18nKeyless` for Swift, `i18n-keyless-kotlin`) share one version.

This project follows [Keep a Changelog](https://keepachangelog.com/) and
[Semantic Versioning](https://semver.org/).

## [3.11.0] — 2026-12-28

### Changed

- **`POST /translate` carries `priorityLanguage`**: the language the reader is waiting for
  (the current language on a device, the language of the call on a server). The API
  translates that language first and answers as soon as it is written; the other languages
  are written in the background. A new key shows up in the reader's language in about the
  time of one translation instead of 47. Older APIs ignore the field.
- The node SDK (and the Python and Go ports) now include the language in the key that
  shares concurrent misses of one key, since the answer may hold the asked language only.

## [3.10.0] — 2026-12-13

### Added

- **`npx i18n-keyless-core init`**: copies the agent skill of your SDK (detected from
  `package.json`, `composer.json`, `Gemfile`, `pubspec.yaml`, `go.mod`, … or `--sdk`) to
  `.claude/skills/<name>/SKILL.md` and `.agents/skills/<name>/SKILL.md`, and adds one line to
  `AGENTS.md` / `CLAUDE.md` (created when neither exists, never duplicated). Idempotent; a
  later run refreshes stale copies; `--check` exits 1 when they are stale. A `SKILL.md` in
  `node_modules` is never read by coding agents. `i18n-keyless-core` now ships every skill
  under `skills/<sdk>/`.

### Documentation

- Every `SKILL.md` and README states the complete price list, the key features (offline
  bundle, user-generated content, human review, self-hosting, MCP) and the evaluation answers,
  rendered from one source by `npm run docs:sync` in the `i18n-keyless-saas` repository.

## [3.9.0]

### Added

- **Node: lazy namespaces.** `init` still loads `defaultNamespace` only. Every other
  namespace is now loaded one language at a time on its first miss
  (`GET /translate/<lang>?namespace=…`, shared by concurrent callers) and served from
  memory; only a string the API does not have yet POSTs. Before, each string of a
  non-default namespace cost one awaited `POST /translate` per process, after every
  restart or deploy. A failed load is not retried: the misses POST one by one, as before.
- **Node: `maxNamespaces`** (default `1000`). Those namespaces form an LRU: past the bound
  the least recently used one is dropped, and downloaded again at its next miss. The memory
  of a server that serves thousands of products or users no longer grows without limit.
  A `POST /translate` answer is kept only for the languages the namespace serves, not all
  48.
- **Node: `loadNamespace(namespace, languages?)`** warms a namespace ahead of time, or
  revalidates it with its ETag (`304`: no body). For `defaultNamespace` it refetches every
  language, which refreshes a long-running process.
- **Go and Python: the same three** (`MaxNamespaces` / `LoadNamespace`, `max_namespaces` /
  `load_namespace`). A lazy namespace is no longer refetched in every language after a miss.

### Changed

- **Usage analytics send only the delta** (node, Go, Python, Laravel, Rails). The usage map
  holds the entries not sent yet: a successful POST empties it, a failed one keeps them for
  the next. A key is recorded once per UTC day. Before, every POST carried the whole history
  of the process. Laravel and Rails send their old map once after the upgrade.

### Fixed

- **API: usage of user-generated rows.** A string sent with `originLanguage` is reported by
  its raw text, while its row is keyed by the primary-language translation, so its
  `last_used_at` stayed at its creation date and the row left the dashboard after 30 days.
  `POST /translate/last-used-translations` now also matches the origin-language cells.

## [3.8.2]

### Fixed

- **A refused key is no longer silent.** When `POST /translate` answers `ok: false` (a 400:
  a `context` over 1000 bytes in UTF-8, a key over 2000 characters, …), the key is never
  created and the app shows the source text. The SDK now warns
  `i18n-keyless: translation refused for key "<key>" - <reason>`. Before, it printed only
  `message`, which the server leaves empty.
- **The server's reason on a 4xx.** The transport returned the status text (`Bad Request`)
  and dropped the JSON body; `error` is now the body's `error` when there is one.

### Changed

- `context` is documented on `TranslationOptions`: 1000 bytes in UTF-8 (the API raised its
  cap from 200 characters), part of the key.

## [3.8.1]

### Changed

- **npm READMEs**: `i18n-keyless-core`, `i18n-keyless-react` and `i18n-keyless-node` now
  ship a README (they had none on npm since the initial publish).
- **npm descriptions**: every package now has a `description` field in `package.json`.
- **Tagline**: the llms.txt and README description line now reflects the full scope of the
  project instead of positioning it as an MVP tool.

## [3.8.0]

### Added

- **The precompiled bundle**: ship the translations with the app and keep the API for the
  misses. `GET /translate/bundle` (and the MCP `export_bundle` tool) export every namespace
  and every enabled language as `manifest.json` plus one `<namespace>/<lang>.json`; the new
  `bundle: { manifest, load }` option of `init` (react, vue, angular, browser, node, and
  every port) seeds a covered namespace from the file instead of fetching it, at boot and on
  a language switch, with the bundle's cursor — so the first fetch after a miss is a delta.
  Storage wins only when newer and in the same language. `load` may return a dynamic
  `import()` so a bundler ships only the rendered language. `getServerTranslations` reads
  the bundle before the network. Core exports `bundleCovers`, `bundleNamespaces`,
  `unwrapBundleFile`, `mergeBundleWithStorage`, `loadBundleSeed`; `docs/PROTOCOL.md`
  sections 4.5 and 7.4 plus `conformance/vectors/bundle-seed.json` specify it.

- **Translation status** (core): a status per (key, language) — `ready`, `pending`,
  `unavailable` — so a developer can show a spinner, a blur, or the source text while a UGC
  translation is on its way, without the SDK deciding for them. `packages/core` exports the
  type `TranslationStatus`, the pure resolver `resolveTranslationStatus`, the store-based
  `getTranslationStatusCore` (no side effect: it never queues), and the pending-set
  bookkeeping `markTranslationPending` / `isTranslationPending` /
  `settlePendingTranslationsAfter` / `subscribeToPendingTranslations`; `translateKey` marks
  a key pending the moment it actually queues a translate-on-miss request, and the queue's
  own dedup rules (section 6) are unchanged. `docs/PROTOCOL.md` section 5.5 specifies the
  derivation rules and the pending-set lifecycle. The react, vue, angular and browser
  packages build their reactive surface (`useTranslationStatus`, the `pending` slot / prop,
  `data-i18n-status`, ...) on top of this next; the node package and the ports are out of
  scope.

## [3.7.0] — 2026-09-08

### Added

- **Plurals, ordinals and gender-like choices** (`count`, `ordinal`, `select`), the answer
  to "a ternary written in French cannot produce the four Russian forms". The source text
  is written in **one** form with `{count}` where the number goes; the API writes, for every
  language *including the primary one*, an ICU MessageFormat message with exactly the CLDR
  categories that language needs (validated against `Intl.PluralRules`), and the client
  picks the branch with `Intl.PluralRules` — zero dependencies, no plural table shipped.
  `<T count={n}>{"{count} articles"}</T>`, `<T count={rank} ordinal>`,
  `<T select={{ gender: user.gender }}>Il est connecté</T>`; the same options on
  `useTranslation`, `getTranslation`, `t()`, the `<i18n-t>` element (`count` / `ordinal`
  attributes, `select` property) and the node functions. A key rendered with `count` /
  `select` is looked up in the primary language too; a row that predates the option, or a
  select value the row never saw, is re-sent once and upgraded server-side. Core exports
  the formatter (`formatIcuMessage`, `formatTranslation`, `pluralCategoriesFor`, ...) and
  `docs/PROTOCOL.md` section 5.4 plus `conformance/vectors/message-format.json` specify it.
  The ports do not render it yet: they store and return such a cell verbatim.

## [3.6.1] — 2026-09-04

### Added

- **Four new ports of protocol v3**, so every stack a team runs shares one API key and one
  dashboard. The API and core register the new `sdk` labels; the conformance vectors
  (`usage-reporting.json`) and `docs/PROTOCOL.md` section 10.1 list them.
  - **`i18n-keyless`** (`ports/python`, PyPI, Python >= 3.9, zero dependencies): the node
    model for a server. `init(...)`, `t(key, lang, context=, namespace=, replace=, ...)` that
    translates on a miss and falls back to the source text, `t_or_raise(...)`; usage on the
    10 s debounce; label `python`. Django, Flask and FastAPI snippets in its README.
  - **`github.com/arnaudambro/i18n-keyless/ports/go/v3`** (`ports/go`, Go >= 1.21, stdlib
    only): the same server model, `New(Config)`, `T(ctx, key, lang, opts...)`,
    `Translate(...)` with the error, functional options; label `go`; versioned by the tag
    `ports/go/vX.Y.Z`.
  - **`I18nKeyless`** (`ports/swift`, SwiftPM, iOS 15 / macOS 12, Foundation only): the
    device model of the Flutter port (storage adapter, `UserDefaults` by default, persisted
    device id, translate-on-miss queue, ETag, usage once per init), an `ObservableObject`
    store and the `I18nKeylessText` SwiftUI view; `server: true` for Vapor. Labels
    `swift-client` / `swift-server`. Published from the mirror repository
    `arnaudambro/i18n-keyless-swift`.
  - **`io.github.arnaudambro:i18n-keyless-kotlin`** (`ports/kotlin`, Maven Central, pure JVM,
    zero dependencies, `HttpURLConnection` and an internal JSON codec so it loads in any
    Android app): the same device model with `MemoryStorage` / `FileStorage` and a six-line
    `SharedPreferences` adapter, listeners for Compose; `server = true` for Ktor and Spring.
    Labels `kotlin-client` / `kotlin-server`.
- `scripts/set-version.mjs` and `scripts/publish.mjs` cover the four ports (`--skip-python`,
  `--skip-go`, `--skip-swift`, `--skip-kotlin`).

### Fixed

- **`i18n-keyless-react`** under Next.js App Router. Next server-renders client components in
  a second module graph (the SSR layer) where the page's `init()` never ran, so the store
  there holds the default config. Three gaps, found wiring the SDK into a Next.js 15 app on
  the edge runtime:
  - `<I18nKeylessProvider>` takes a `primary` prop, the language the source strings are
    written in. `<I18nKeylessText>` and `useTranslation` (both forms) compare the request
    language with the **provider's** primary, never the store's. Before, a French-primary app
    rendered the English source text under `<I18nKeylessProvider lang="fr">` in the SSR
    layer (the store's default primary is `fr`), while `lang="de"` worked by accident. The
    prop is optional where the provider shares `init()`'s module graph (Remix, TanStack
    Start, Astro): it then defaults to the store's primary. Pass it under Next.js. The
    provider warns in development when `primary` is missing on a store that never ran
    `init()`. `useI18nKeylessContext()` exposes it.
  - `I18nKeylessText`, `I18nKeylessProvider` and `useTranslation` ship the `"use client"`
    directive in `dist`, so a Server Component renders `<T>` directly instead of re-exporting
    it from a client module. `init`, `getServerTranslations` and the request-scope helpers
    carry no directive and stay callable from Server Components.
  - `getServerTranslations` no longer caches `{}` after a failed or timed-out fetch for the
    life of the process: only a successful, non-empty response is cached, a failure answers
    `{}` for that request and is retried on the next one. A rejected fetch now returns `{}`
    instead of throwing.
- **`i18n-keyless-vue`**: the same `primary` on `<I18nKeylessProvider>` and on the
  `I18nKeyless` plugin options (defaults to `config.languages.primary` when the plugin
  receives `config`), read by `<T>`, `t()` and `useTranslation()` before the store's; the same
  development warning; `getServerTranslations` no longer caches a failed fetch.
- **`i18n-keyless-angular`**: `I18nRequestScope` (hence `provideI18nKeylessServer`) accepts
  `primary`; `<i18n-t>`, the `t` pipe and `resolveTranslation` read it before the store's.
- Every npm package now has a suite that runs with a primary language other than the store
  default (`en` instead of `fr`) and a target language equal to that default: a code path
  that falls back to the default primary fails those tests instead of passing by coincidence
  (`primary-not-default.test.ts` in core, node, browser and angular; the provider and server
  suites in vue; `ssr-render.test.tsx` in react).
- `examples/nextjs`: `<Providers>` passes `primary`; the `[lang]` page is a Server Component
  rendering `<T>` directly; the bare `/` redirect lives in a `(root)` route group with its own
  root layout, so `next build` passes.

## [3.6.0] — 2026-09-03

### Added

- **`i18n-keyless-react`**: `useTranslation()` called **without a text** returns a reactive
  `t(text, options?)` function (type `TranslateFunction`) — for a component with many
  strings, or strings inside an array or a `.map()`, where one hook per string does not fit.
  The hook's options are the defaults, a call's options merge over them; same resolution and
  the same `<I18nKeylessProvider>` SSR behaviour as the string form. The string form is
  unchanged.
- **`i18n-keyless-rails`** (`ports/rails`, RubyGems, Ruby >= 3.1, Rails 7.0 to 8.x): a new
  port of protocol v3 for Ruby on Rails. An `I18n` backend chained after the application's
  own (`I18n::Backend::Chain`), so `t('Welcome to our app')` with a source string resolves
  through the API while YAML keys (`t('users.index.title')`, a Symbol, a `scope:`) keep
  working, win, and are never sent (`I18nKeyless.keyless_key?`, `config.rails_key_pattern`).
  Dictionaries in `Rails.cache` with ETag revalidation, misses sent after the response
  (`I18nKeyless::Middleware`, a `Rack::BodyProxy`), after each ActiveJob, at exit, or as an
  `I18nKeyless::TranslateMissingKeysJob` with `I18N_KEYLESS_QUEUE`; usage analytics on the
  node rules; `context:` and `namespace:` through `t()` options or the `i18nk()` helper
  (views, controllers, mailers, jobs); `%{name}` placeholders stay I18n's. Same
  `I18N_KEYLESS_*` environment names and cache key layout as the Laravel port. Runtime label
  `rails` (a server, counted like `node`): `isServerRuntime` in core and in the API learn it,
  `conformance/vectors/usage-reporting.json` lists it.

### Changed

- **`i18n-keyless-core`** (and every SDK built on it): `getTranslationCore` — hence
  `getTranslation()`, `t()`, `<I18nKeylessText>` — returns the source text (with `replace`
  applied) before `init()` has run, instead of throwing `config is not initialized`. A
  component tree rendered without the app entry (Storybook, a unit test, a build step) shows
  the primary language and sends nothing. `i18n-keyless-react` records no usage in that state.

### Fixed

- `SKILL.md`: `getSupportedLanguages()` returns the language codes from `init()`, not
  `{ label, value }` pairs.

## [3.5.0] — 2026-08-27

### Added

- `i18n-keyless-node` exports `awaitForTranslationOrThrow`: the same Proxy-wrapped lookup as
  the former `awaitForTranslation` (rejects on failure; an ignored rejection crashes the
  process by design), for scripts and build steps.
- `i18n-keyless-node` exports `awaitForTranslationOrFallbackToOriginal`: same lookup and same
  POST, but never rejects — a failed POST returns the key with `replace` applied, exactly
  like a miss already does. Use it in request handlers, where one failed translation must
  not fail the whole request; use `awaitForTranslationOrThrow` in a script or a build step,
  where an ignored rejection crashing the process is the point.

### Deprecated

- `awaitForTranslation` (`i18n-keyless-node`) is now an alias of `awaitForTranslationOrThrow`
  (identical behaviour). It will be removed in 4.0.0.

## [3.4.0] — 2026-08-27

### Added: four new SDKs, all on the same protocol

Same wire format, same `context` / `replace` / `namespace` / `unpersistedNamespace` /
`forceTemporary` / `originLanguage` options, same storage keys (an app that migrates keeps
its cache and its device id), same dashboard and API key.

- **`i18n-keyless-vue`** (`packages/vue`): Vue 3 (>= 3.3). The `I18nKeyless` plugin
  registers `<T>` / `<I18nKeylessText>` and `<I18nKeylessProvider>`; `useI18nKeyless()`
  gives `t()` for attributes, `useTranslation()` a computed string, `getTranslation()` the
  plain function. Localized SSR through the plugin options `{ lang, translations }`,
  `getServerTranslations`, `runWithI18nKeyless`, `getUsedTranslationsSnapshot`; a Nuxt
  plugin file is documented, no Nuxt module. Runtime labels `vue-client` / `vue-server`.
- **`i18n-keyless-angular`** (`packages/angular`): Angular >= 17.1, standalone APIs, signals,
  works zoneless. `provideI18nKeyless(config)`, the `<i18n-t>` component, the impure `t`
  pipe, `I18nKeylessService` (`translate()`, `translation()` signal, `currentLanguage`,
  rxjs bridges), `provideI18nKeylessServer()` for localized Angular SSR. Built with `ngc`
  (`@angular/compiler-cli` devDependency) in `prepublishOnly`, so the published `dist` is
  Ivy partial and AOT-ready. `storage` defaults to `localStorage` in the browser. Runtime
  labels `angular-client` / `angular-server`.
- **`i18n-keyless-browser`** (`packages/browser`): framework-free. A plain store
  (`subscribe`, `getState`), `getTranslation` / `resolveTranslation` / `watchTranslation`,
  `translateDom()` for `data-i18n` elements, the `<i18n-t>` web component
  (`defineI18nT()`), and an `./auto` entry that reads its config from the `data-*`
  attributes of one script tag and exposes `window.i18nKeyless`. Covers Svelte, Alpine,
  htmx, jQuery, plain HTML. Runtime label `browser`. Supersedes `packages/web-component`.
- **`i18n-keyless/laravel`** (`ports/laravel`, Composer, PHP >= 8.2, Laravel 11 to 13): the
  existing `__('...')` calls (JSON keyless mode) resolve through the API via
  `Lang::handleMissingKeysUsing`, dictionaries in Laravel's cache with ETag revalidation,
  misses sent after the response (or as a `TranslateMissingKeys` job with
  `I18N_KEYLESS_QUEUE`), usage analytics on the node rules, `i18nk()` for a `context`.
  Two required `.env` lines: `I18N_KEYLESS_API_KEY` and `I18N_KEYLESS_LANGUAGES`. Runtime
  label `laravel` (a server). PHPUnit suite on Orchestra Testbench.
- **`i18n_keyless`** (`ports/flutter`, pub.dev, Dart >= 3.6, Flutter >= 3.27):
  `I18nKeylessClient`, `I18nKeylessScope`, the `T('...')` widget and `context.t('...')`,
  `Lang` as an enum, `SharedPreferencesStorage` / `MemoryStorage`, a pure-Dart entry
  (`i18n_keyless_core.dart`) for CLIs and servers. Runtime label `flutter` (a device).

Examples: `examples/vue-vite`, `examples/angular`, `examples/browser`, `examples/laravel`.
Each new package ships its own `SKILL.md`; the root skill lists them under "Other
frameworks".

### Added: the protocol specification and the conformance suite

- `docs/PROTOCOL.md`: the language-neutral wire protocol (configuration, headers, timeout
  and retry, the four endpoints, resolution, the queue, bulk fetch and ETag replay, usage
  analytics, identity, storage keys, SSR rules, the 48 codes). Every client statement is
  derived from the reference code and every server statement was verified against the API
  source (section 16).
- `conformance/vectors/*.json`: seventeen self-describing vector files, replayed by
  `packages/core/__tests__/conformance.test.ts`, by the Laravel suite
  (`tests/Conformance/VectorsTest.php`) and by the Flutter suite.
- `docs/PORT_CHECKLIST.md`: what a new port must ship before it is called conformant.

### Added: `sdk` runtime labels for the new SDKs (`i18n-keyless-core`)

`SdkRuntime` gains `vue-client`, `vue-server`, `angular-client`, `angular-server` and
`browser`; the ports send `laravel` and `flutter`. The rule, shared with the API and
exported as `isServerRuntime(runtime)`: `node`, `laravel` and every `*-server` label are
servers (no `unique_id`, counted by connection, read-only usage except `node`); everything
else is a device. `identityHeaders` now applies that rule instead of comparing with
`react-client`, so a new client label sends its device id.

### Added: pure protocol helpers exported by `i18n-keyless-core`

Additive, for the conformance suite and for ports written on top of core:
`DEFAULT_API_URL`, `storageKeyFor`, `queueIdFor`, `applyReplace`, `buildDictionaryUrl`,
`etagCacheKey`, `TIMEOUT_MS`, `RETRY_DELAYS_MS`, `MAX_ATTEMPTS`, `isRetryableStatus`,
`httpErrorMessage`, `resolveSdkRuntime`, `isUsageReportingEnabled`, `isServerRuntime`,
`UNIQUE_ID_ALPHABET`, `UNIQUE_ID_LENGTH`, and the `SdkPackage` type. No behaviour change
for existing callers.

### Fixed: the translate response's row `id` was cached as Indonesian (`i18n-keyless-node`)

`POST /translate` answers with the stored row, whose flat `id` field is the numeric row
id. The node SDK filtered the answer by language code only, and `id` is the code of
Indonesian, so the row id was stored as the Indonesian translation of every key translated
through the node SDK. The filter now also requires a non-empty string
(`packages/node/__tests__/translate-row-id.test.ts`).

## [3.3.0] — 2026-08-26

### Fixed — SSR rendered the source text for the store's default primary language

`<I18nKeylessText>` read the config through a zustand selector. Under `renderToString` —
and on the client's hydration render — React feeds `useSyncExternalStore` the store's
*server snapshot*, which zustand implements as `getInitialState()`: the default config
(`primary: "fr"`, no API key), not the one `init()` set. So with a Provider or a request
scope set to `fr`, the SDK compared `fr` with a primary of `fr`, decided the text was already
in its source language, and rendered it untranslated. Every other language rendered fine,
which is how it survived: the app that found it is English-primary and its most-tested
language is French.

The fix is in the store hook itself: `useI18nKeyless(selector)` now hands React the real
current state as its server snapshot, so every selector — the config, `useCurrentLanguage()`,
your own — reads what `init()` and `hydrateFromServer()` put there, on the server and on
the hydration render. And `useCurrentLanguage()` now answers with the `<I18nKeylessProvider>`
language when one is present: the language the subtree renders in, on both sides.

### Added — `useTranslation(text, options)` in `i18n-keyless-react`

The hook behind `<I18nKeylessText>`, exported. It returns the translated **string**, for
the places an element cannot go — a `placeholder`, a `title`, an `aria-label`, a string
handed to another library (a markdown renderer, a navigator's `tabBarLabel`).

Until now the only string API was `getTranslation()`, a plain function: it does not
subscribe to the store, and under SSR it reads the `AsyncLocalStorage` scope, which
TanStack Start does not have active while the component tree renders. So a placeholder
either stayed in the previous language after a switch, or rendered the primary language on
the server whatever the request asked for. Consumers worked around it by re-implementing
the component's internals — the storage key format, the primary-language shortcut, the
`replace` regex — and every copy drifted (no `originLanguage`, no SSR snapshot recording,
a hardcoded primary language).

`useTranslation` is that internal, so it cannot drift: `<I18nKeylessText>` is now
`useTranslation` plus a fragment. Same options as the component. Reactive. Reads
`<I18nKeylessProvider>` first, then the request scope, then the store — exactly like `<T>`.

`getTranslation()` is unchanged and remains the right call **outside** a component: a
loader, `head()`, a utility.

## [3.2.0] — 2026-08-26

### Fixed — the MAU over-count

The API counts one "monthly active user" per distinct `unique_id` header, and it minted a
brand-new id for every request whose header was empty. Only the two bulk `GET` routes echo
that id back — `POST /translate` and `POST /translate/last-used-translations` do not. So an
empty header was never "one anonymous request": it was **one brand-new billed user, for
that one request, forever**. A React Native project with under 500 real users reported
**5,517 MAU**, 41,077 of its 41,371 ids having made exactly one request.

Three leaks fed it:

- **The usage POST carried no `unique_id` header at all.** `init()` flushes usage on every
  boot, so every app launch on every install minted a throwaway user. Both
  `i18n-keyless-core` and `i18n-keyless-node` were affected.
- **`init()` is async, and requests raced it.** The device id was read from storage last,
  after the translations, the usage map and the language. Components that had already
  mounted fired their misses during that window with an empty header.
- **A server process started with an empty id**, let the API mint one, and only learned it
  back from the boot fetch — so every restart began a new user.

A device and a server are now identified in the two different ways that actually suit them,
and every request says which it is via a new `sdk` header:

- **`react-client`** (browser, React Native) — behind NAT and roaming the source IP means
  nothing, so the SDK generates its own id, persists it under `i18n-keyless-user-id`, and
  sends it. It resolves that id **first** in `hydrate()`, and `init()` holds every outbound
  request until it is known, so nothing races the boot.
- **`react-server`** (SSR, or `ssr: true`) and **`node`** — a server sends **no id at all**.
  Any id a server invented would be wrong in one direction or the other: fresh per boot
  inflates the count, pinned across a fleet collapses it. The API counts the source
  connection, which the client cannot shape.

Consequences worth knowing:

- There is **no `uniqueId` config option and no environment variable**. Both existed in a
  draft of this release and were removed: either would let one value be pinned across a
  fleet, and it is our own meter.
- **Nothing is written to disk.** A cache file for the server id was also drafted and
  removed — a translation library has no business writing to a disk the caller never
  mentioned.
- **A response can no longer re-identify a device.** The id a bulk `GET` echoes back is
  adopted only when the install has none.
- **`clearI18nKeylessStorageAndStore()` keeps the device id.** It clears the translation
  cache, not the identity; wiping it billed one extra user per logout.

Existing installs keep the id they already have.

### Fixed — `awaitForTranslation` had its two failure cases backwards (`i18n-keyless-node`)

`awaitForTranslation` is meant to be fatal when you ignore a failure: a server that cannot
translate must fail loudly rather than serve the wrong text. It did the opposite, in both
directions.

The wrapper attached a logging `.catch()` to the promise and returned **that same promise**.
A `.catch()` marks the promise it is attached to as *handled*, so:

- **ignoring the rejection crashed nothing** — the promise you were handed already counted
  as handled, so Node never reported it. The failure was silent.
- **handling it correctly crashed the process** — the logger re-threw, and a re-throw inside
  a `.catch()` builds a *second* rejected promise no caller can reach. It fired behind a
  perfectly correct `try/catch`, and Node terminates on an unhandled rejection by default
  since v15.

The wrapper now returns the **derived** promise — the only one the caller holds, and the one
carrying the rejection. Ignore it and the process crashes, as intended; catch it and your
fallback runs. The guidance moved into the error itself, so Node's crash report names the
key and says what to do, and the original failure is kept as the error's `cause`.

### Fixed — the core and node suites never ran on publish

Only `i18n-keyless-react` ran its tests in `prepublishOnly`. Both other packages now do too.
A stale assertion in `packages/core/__tests__/api.test.ts` had been failing since the 10 s
timeout landed in 3.1.0: it asserted that `fetch` received the caller's `init` untouched,
and `fetchWithRetry` now adds a `signal`. It asserts the passthrough plus the signal instead.

### Added

- `i18n-keyless-core` exports `generateUniqueId`, `isUniqueId`, `setUniqueId`, `getUniqueId`,
  `resolveUniqueIdForRequest`, `setSdkRuntime`, `getSdkRuntime`, `identityHeaders`,
  `holdRequestsUntilUniqueIdIsKnown`, `releaseUniqueIdGate`, `whenUniqueIdIsKnown`, and the
  `SdkRuntime` type.

### Removed

- `I18nKeylessNodeStore.uniqueId`. The node SDK holds no identity of its own.

## [3.1.0] — 2026-08-24

### Added — conditional dictionary fetches with ETag / `If-None-Match`

Dictionary fetches now use HTTP conditional requests. The SDK keeps the `ETag` of every
dictionary it fetched, then replays it as `If-None-Match`. An unchanged namespace answers
`304 Not Modified` with **no body**, and the SDK keeps the dictionary it already stored.

Once it holds an ETag, the SDK **drops `last_refresh` from the URL**. Freshness travels in
the header instead, so the URL becomes stable and any shared HTTP cache — a CDN, a proxy —
can serve it.

- `I18nKeylessResponse` and `I18nKeylessAllTranslationsResponse` gained an optional
  `etag?: string` and `notModified?: boolean`. Additive, so non-breaking.
- The ETag map is **in-memory only**. After a restart the first fetch is a plain `200`,
  exactly as before. `i18n-keyless-core` keys it by (API key, language, namespace);
  `i18n-keyless-node` keys it by namespace.
- `etagCacheKey(apiKey, lang, namespace)` is exported from `i18n-keyless-core`.

The API still supports `last_refresh` forever, so an older SDK is unaffected.

### Added — network resilience on every API call (`i18n-keyless-core`)

The four `api.*` methods now share one `fetchWithRetry`:

- a **10 s timeout** (`AbortController`), so an app never hangs on a slow translation API,
- **3 attempts** total, with a 500 ms then a 1500 ms backoff,
- retries a **network error, a 5xx and a 429** — all transient,
- **no retry on any other 4xx**: a wrong key stays wrong, and a retry only burns quota,
- **never throws**. Every failure resolves to `{ ok: false, error }`, so the app falls back
  to its stored translations instead of showing empty text. A timeout reports
  `error: "timeout"`.

A failed call never clears the cached translations. There is no wire-format change and the
`Version` header is untouched. Backward compatible.

### Changed — `<T>` re-renders only when its own text changes (`i18n-keyless-react`)

`<I18nKeylessText>` selected the whole `translations` map. `setTranslations` rebuilds that
object on every batch that lands, so zustand's `Object.is` check always failed and **every
`<T>` on the page re-rendered** — including the ones whose text had not changed, and the
ones belonging to a different namespace. `<T>` now selects the single string it renders.

Measured on a 50-`<T>` page (`packages/react/__tests__/render-count.test.tsx`):

| Event | Before | After |
| --- | --- | --- |
| A batch lands for another namespace (chat / checkout / UGC) | 50 re-renders | 0 |
| A batch adds one new key | 50 re-renders | 1 |
| Language switch | 50 re-renders | 50 (all texts really do change) |

Apps that use namespaces, and above all apps with high-cardinality
`unpersistedNamespace` namespaces (one per discussion), gain the most. No API change.

### Docs — `getTranslation()` needs `useCurrentLanguage()` in the same component

`getTranslation` is a plain function: it reads the store once and never subscribes. The
component that calls it therefore does not re-render on a language switch, and its text
stays in the previous language — while the `<I18nKeylessText>` around it updates, because
`<T>` subscribes on its own. Call `useCurrentLanguage()` at the top of any component that
calls `getTranslation()`, even when you ignore the return value. The README and the JSDoc
now state the rule, and the ReactMarkdown recipe applies it.

## [3.0.0] — 2026-08-04

### Added — all 50 App Store localizations (19 → 48 language codes)

i18n-keyless now covers every [App Store
localization](https://developer.apple.com/help/app-store-connect/reference/app-information/app-store-localizations/),
including the 11 languages Apple added in March 2026. 29 new languages: `bn`, `ca`, `hr`,
`da`, `fi`, `gu`, `he`, `hi`, `id`, `kn`, `ms`, `ml`, `mr`, `no`, `or`, `pa`, `sk`, `sl`,
`ta`, `te`, `th`, `uk`, `ur`, `vi`, plus the variants `zh-Hant`, `pt-BR`, `es-MX`, `fr-CA`
and `en-GB`.

**Most codes stay bare on purpose.** A bare language code matches every region of that
language — `fr` covers fr-FR, fr-CA, fr-BE and fr-CH — so adding a region *narrows* it.
Regions are used only where the translation is genuinely different text: `zh-Hans`/`zh-Hant`
(a script, not a region — Simplified and Traditional aren't mutually readable, so there is no
bare `zh`), `pt-BR`, `es-MX`, `fr-CA`, `en-GB`. You are billed per language you opt into, so
`['pt']` is one translation and `['pt', 'pt-BR']` is two.

### Added — `resolveLang`, `toAppStoreLocale` (`i18n-keyless-core`)

- **`resolveLang(tag, { supported, fallback })`** maps any BCP-47 tag — `navigator.language`,
  `Localization.getLocales()[0].languageTag`, an `Accept-Language` entry — onto a language you
  ship, most specific match first: `"pt-BR"` → `pt-BR`, `"pt-AO"` → `pt`, `"zh-TW"` →
  `zh-Hant`, `"es-419"` → `es-MX`. Underscores and any casing are accepted (`"zh_CN"`,
  `"PT-br"`). With `supported`, the walk continues to the next candidate when a more specific
  one isn't in your list, so a `pt-BR` device on an app shipping only `pt` gets `pt`.
- **`toAppStoreLocale(lang)`** maps a language onto its App Store Connect listing slot
  (`"fr"` → `"fr-FR"`, `"pt"` → `"pt-PT"`), for pushing localized metadata, screenshots or
  release notes. Also exported as the `APP_STORE_LOCALES` record. Apple's `en-AU` and `en-CA`
  slots have no dedicated language — fill them from `en`.

### Changed — `primary` accepts any supported language

`PrimaryLang` was `"fr" | "en"`; it is now every language in `AVAILABLE_LANGS`. You can write
your app in any of the 48.

### BREAKING — `cn` → `zh-Hans`, `cz` → `cs`

The only two codes that moved. Both were country codes standing in for a language; they are
now the standard ones. **The other 17 v2 codes** — `fr`, `en`, `nl`, `it`, `de`, `es`, `pl`,
`pt`, `ro`, `hu`, `sv`, `tr`, `ja`, `ru`, `ko`, `ar`, `el` — **are unchanged and travel
identically on the wire.**

Update your config:

```diff
  languages: {
    primary: 'fr',
-   supported: ['fr', 'en', 'cn', 'cz'],
+   supported: ['fr', 'en', 'zh-Hans', 'cs'],
  }
```

A `cn` or `cz` persisted by a v2 install is not recognised by v3 and falls back to
`languages.fallback`. If you run your own backend, rename the two codes in your stored data.

### Fixed — `setLanguage` fetched the requested language, not the resolved one

`setCurrentLanguage(lang)` set the store to the *validated* language but downloaded
translations for the **raw** one, so passing an unsupported code switched the UI to the
fallback while fetching a language the store never used — a wasted round-trip, and an empty
result merged into the store. It now fetches the language it switched to.

## [2.6.1] — 2026-07-22

### Fixed — crash in `getTranslationCore` with the `replace` option

- **`getTranslation(key, { replace })` threw `Cannot read properties of undefined
  (reading 'replace')`** when the current language differed from the source language and
  the translation hadn't arrived in the store yet (first render, offline, or key not yet
  translated server-side). The no-replace path already fell back to the key
  (`translation || key`); the replace path now does the same before interpolating.
  `i18n-keyless-node` was not affected (it guards on `translation` before interpolating).

## [2.4.2] — 2026-06-22

### Fixed — Metro/React Native bundling of `request-scope`

- **`i18n-keyless-react` failed to bundle under Metro (Expo / React Native)** with
  `Invalid call ... import(__rewriteRelativeImportExtension(... "node:async_hooks"))`. The
  tsconfig's `rewriteRelativeImportExtensions` wraps every variable-specifier dynamic
  `import()` in a `__rewriteRelativeImportExtension(...)` runtime helper, and Metro refuses
  to parse a function call inside `import()`. The server-only AsyncLocalStorage load in
  `request-scope.ts` now goes through the `Function` constructor
  (`new Function("return import('node:async_hooks')")`), which is opaque to both tsc's
  emit and every bundler's static resolver — so no helper is emitted and no Node builtin is
  pulled into a client graph. The branch is still server-only and try/caught, so the
  browser / React Native degrade to a no-op exactly as before (verified the load works in
  Node; SSR scoping unchanged).

## [2.4.1] — 2026-06-22

### Changed — usage analytics are now namespace-aware

Following 2.4.0's namespaces, the usage endpoint (`POST /translate/last-used-translations`)
now reports **which namespace** each key was used under, so the backend can mark `last_used`
on the exact `(key, context, namespace)` row instead of every copy of the string.

- The request body's flat `translationsUsage` is replaced by a single
  **`translationsUsageByNamespace`** map: `{ "<namespace>": { "key__context": "YYYY-MM-DD" } }`,
  with the default namespace under the key `"default"`.
- **`unpersistedNamespace` namespaces are excluded** from usage reporting (they'd flood the
  prune signal; reclaim them by their own lifecycle, or use the per-namespace `GET` as a
  namespace-level liveness signal).
- Internally the react/node stores keep a single usage map keyed by namespace; the react
  store persists it under the same `i18n-keyless-translations-usage` key and discards any
  pre-2.4.1 flat blob on hydrate (usage is ephemeral).

### Backend note

Clients on versions **< 2.4.1 still send the old flat `translationsUsage`** (no namespace) —
treat that as the `"default"` namespace. New clients send only `translationsUsageByNamespace`.
Custom `sendTranslationsUsage` handlers keep their existing signature and receive the
default-namespace bucket.

## [2.4.0] — 2026-06-22

### Added — translation namespaces

Split a project's translations into **namespaces** so a client fetches and persists only
the slice it renders, instead of the whole project. This fixes the browser storage quota
error (`Setting the value of 'i18n-keyless-translations' exceeded the quota`) and reduces
download size.

- **`namespace` option** on every translation call:
  - `<I18nKeylessText namespace="checkout">…</I18nKeylessText>` (`i18n-keyless-react`)
  - `getTranslation(key, { namespace })` (`i18n-keyless-react`)
  - `awaitForTranslation(key, lang, { namespace })` (`i18n-keyless-node`)
- **`defaultNamespace`** config option (all packages) — applied when a call doesn't pass
  its own `namespace`; per-call always overrides.
- **Per-namespace storage & fetch** (`i18n-keyless-react`): each namespace persists under
  its own key (`i18n-keyless-translations__<ns>`) with its own delta cursor
  (`i18n-keyless-last-refresh__<ns>`); a `i18n-keyless-namespaces` index lets `hydrate()`
  reload them. Only the namespaces actually rendered are bulk-fetched (each on queue-empty
  and on language change).
- **`unpersistedNamespace: true`** flag (option + `<I18nKeylessText>` prop) — keeps a
  high-cardinality/transient namespace (e.g. one per discussion) **in memory only**: never
  written to storage, never in the persisted index, never reloaded at boot or refetched on
  language switch. No effect in `i18n-keyless-node` (in-memory regardless).

### Backend / wire contract (for self-hosted `API_URL`)

Additive and backward compatible — the **default** namespace is omitted from the wire, so
non-namespaced projects send byte-identical requests.

- `POST /translate` body gains an optional `namespace` (omitted when default).
- `GET /translate/:lang` (react) and `GET /translate/` (node) gain an optional
  `&namespace=<ns>` query param (omitted when default). A namespaced GET should return
  **only** that namespace's translations; no `namespace` ⇒ the default bucket.

### Fixed

- **`clearI18nKeylessStorage` now actually clears.** It iterated `Object.keys(storeKeys)`
  (property names) instead of `Object.values` (the real storage keys), so it deleted
  nothing. It now removes every fixed key **and** each per-namespace translations /
  last-refresh key (read from the namespaces index).

### Notes

- **No breaking changes.** The default namespace reuses the legacy
  `i18n-keyless-translations` / `i18n-keyless-last-refresh` keys, so existing installs
  hydrate with no migration. Lookups remain a flat, merged in-memory map (display is
  namespace-agnostic); namespace only affects what is fetched and how it is persisted.
- Reassigning **existing** translations to a namespace is a backend operation (re-tag the
  key server-side); the client picks up the new layout via the namespaced GET.

## [2.3.0] — 2026-06-09

### Added — per-page SSR translation snapshot

- **`getUsedTranslationsSnapshot()`** (`i18n-keyless-react`) → `{ lang, translations } |
  undefined` — like `getRequestScope()` but `translations` contains only the keys the
  current render actually used (∩ the keys available). Serialize THIS instead of
  `getRequestScope()` to embed a per-page subset into the SSR HTML rather than the full
  language set — important for large translation sets. The full set stays in scope for
  resolution during render; only the serialized payload is narrowed.
  - `getTranslation` and `<I18nKeylessText>` record each key they touch into a per-request
    `Set` held in the AsyncLocalStorage scope — a plain `Set.add`, no store write / no
    setState (no render-time update warning), isolated between concurrent requests.

### Notes

- Additive and non-breaking: `getServerTranslations`, `getRequestScope`,
  `hydrateFromServer`, `runWithI18nKeyless` keep their signatures. SPA mode unchanged.
- **Client navigation invariant:** keep calling `init()` — the per-page subset seeds the
  first paint via `hydrateFromServer`, and `init()`'s background full fetch then fills the
  store with the complete set for client-side navigation. Use the full
  `getRequestScope()` snapshot for small sets, `getUsedTranslationsSnapshot()` for large
  ones. `node:async_hooks` stays server-only.

## [2.2.0] — 2026-06-09

Two SSR correctness fixes surfaced by a TanStack Start (React 19, streaming) app that
calls the imperative `getTranslation(key)` pervasively in render.

### Added

- **`hydrateFromServer({ lang, translations })`** (`i18n-keyless-react`) — synchronously
  seeds the store from a server snapshot **before React's first client render**, so the
  imperative `getTranslation(key)` returns the correct language on the very first render
  (no hydration mismatch, no blink). Call it in the client entry, before `hydrateRoot`,
  with the `{ lang, translations }` the server serialized into the HTML (read on the
  server from `getRequestScope()`). The component path (`<I18nKeylessText>`) is covered by
  `<I18nKeylessProvider>`; the function path needs this because a plain function can't read
  React context.

### Fixed

- **Hydration mismatch / blink with `getTranslation` (Bug 1).** On a cold cache the client
  store had the right `currentLanguage` but an empty translations map at first render, so
  `getTranslation` fell back to the primary language and React re-rendered after the async
  fetch. Fixed by `hydrateFromServer` (above); `init()`'s async `hydrate()` now treats an
  applied server snapshot as authoritative and no longer overwrites the seeded
  language/translations from storage.
- **`getTranslation` triggered a store write during render (Bug 2).** Usage recording
  (`setTranslationUsage`) ran synchronously during the caller's render, making React 19
  log "Cannot update a component while rendering a different component". Usage recording is
  now deferred to a microtask (it never needs to affect the current render). Server
  read-only behavior is unchanged.

### Notes

- No breaking changes; SPA mode unchanged (`hydrateFromServer` is opt-in; the snapshot
  flag is never set in SPA). `node:async_hooks` still stays out of browser bundles.

## [2.1.0] — 2026-06-09

### Added — SSR for the imperative `getTranslation`

- **`runWithI18nKeyless(scope, fn)`** (`i18n-keyless-react`) — runs a server render with
  a per-request scope active so every **`getTranslation(...)`** call *and*
  `<I18nKeylessText>` rendered within it resolves in `scope.lang` using
  `scope.translations`, across `await`s and streaming, with full isolation between
  concurrent requests (via `AsyncLocalStorage`). This makes the imperative
  `getTranslation` SSR-correct **without rewriting call sites** — wrap the render once.
  Complements v2.0's `<I18nKeylessProvider>` (which only covers `<T>`).
- **`getRequestScope()`** and type **`I18nRequestScope`** (`i18n-keyless-react`) —
  exported alongside, to read the active request scope.

### Notes

- **No breaking changes; SPA-safe.** `runWithI18nKeyless` is server-only and a no-op in
  the browser. `AsyncLocalStorage` is loaded via a guarded dynamic import, so
  `node:async_hooks` never enters browser/React Native bundles (verified with an
  esbuild `--platform=browser` build). Existing `getTranslation`/`<T>` behavior is
  unchanged when no scope/provider is present.
- Requires `AsyncLocalStorage` (Node ≥ 20.10 and most edge runtimes; Cloudflare Workers
  needs a flag — where unavailable, scoping degrades to a no-op and `<I18nKeylessProvider>`
  still covers `<T>`).

## [2.0.0] — 2026-06-08

### Headline — Native SSR support

i18n-keyless now works under server-side rendering (TanStack Start, Next, Remix,
Expo Router server output, …). You can server-render in any supported language and
hydrate without a flash or mismatch.

> **No breaking changes.** This is a feature major, not a breaking one. Existing
> browser/SPA apps upgrade with **no code changes** — every previous export keeps its
> signature, and `<I18nKeylessText>` behaves identically when no SSR provider is
> present. The major version marks the significance of the SSR feature, not a
> migration. See [`docs/SSR.md`](./docs/SSR.md).

### Added

- **`<I18nKeylessProvider lang translations>`** (`i18n-keyless-react`) — per-request
  React context. `<I18nKeylessText>` ("`<T>`") reads `lang`/`translations` from it
  first and falls back to the global store when absent, so a single server render can
  produce HTML in a chosen non-primary language without leaking state across concurrent
  requests. On the client it seeds the store on mount for flash-free hydration.
- **`getServerTranslations(lang)`** (`i18n-keyless-react`) — fetches the translations
  map for `lang`, cached per process (each language fetched at most once per boot).
  Returns `{}` for the primary language and on fetch failure.
- **`clearServerTranslationsCache(lang?)`** (`i18n-keyless-react`) — evicts one or all
  languages from that cache (e.g. after publishing new translations).
- **`createMemoryStorage()`** (`i18n-keyless-react`) — in-memory storage adapter, used
  automatically as the server default and exported for explicit use.
- **`useI18nKeylessContext()`** (`i18n-keyless-react`) — read the current provider
  value (or `null` in SPA mode).
- **`ssr?: boolean`** config flag — forces read-only behavior (no usage analytics) even
  in an environment where `window` exists.
- `clearI18nKeylessStorageAndStore` is now exported from `i18n-keyless-react`.

### Changed

- **`storage` is now optional on the server.** When `storage` is absent **and**
  `typeof window === "undefined"`, `init` defaults to an in-memory adapter instead of
  throwing. In the browser a missing `storage` still throws loudly (it is a real
  misconfiguration). This removes the main SSR footgun — no more no-op storage hacks.
- **The server is read-only.** On the server (`typeof window === "undefined"`) or with
  `ssr: true`, translation-usage analytics are neither recorded nor sent. This avoids
  per-boot / per-request usage POSTs and keeps crawler renders from polluting the
  "which translations are still used" signal. **Translate-on-miss is unaffected** —
  missing keys are still requested.

### Fixed

- **`dist` is now valid native Node ESM.** Relative imports emit explicit `.js`
  extensions (`allowImportingTsExtensions` + `rewriteRelativeImportExtensions`), so the
  packages no longer throw `ERR_MODULE_NOT_FOUND` when externalized in a Node SSR
  runtime. Previously consumers needed a bundler workaround
  (`ssr.noExternal`) — that workaround is no longer required.
- JSON imports use `with { type: "json" }` import attributes, valid under native Node
  ESM.
- `i18n-keyless-node` no longer emits a broken bare `import … from "types"` (now
  `./types`).

### Upgrade notes

- **SPA / browser apps:** none. Drop-in.
- **SSR apps that used workarounds:** you can remove `ssr.noExternal` for
  `i18n-keyless-*` from your bundler config, and remove any no-op server storage — omit
  `storage` on the server and it defaults to in-memory. To server-render non-primary
  languages, wrap your tree in `<I18nKeylessProvider>` fed by `getServerTranslations`.
  See [`docs/SSR.md`](./docs/SSR.md).
- **Minimum runtime:** Node ≥ 20.10 or a modern bundler (Vite, esbuild, webpack 5,
  Rollup 3+) — required for the JSON import attributes.
