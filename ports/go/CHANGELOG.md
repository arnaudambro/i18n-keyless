# Changelog

## 3.11.0

- `POST /translate` sends `priorityLanguage`, the language of the call. The API translates it first and answers; the other languages are written in the background, so a miss returns in about the time of one translation. The key that shares concurrent misses of one string now includes the language, since the answer may hold the asked language only.

## 3.10.0

- The skill and the README now state the prices, the offline bundle, the human review and the self-hosted edition. `npx i18n-keyless-core init --sdk go` copies the skill into a project.

## 3.9.0

- Lazy namespaces, like the node SDK. `Init` still loads the default namespace only; every
  other namespace is now loaded one language at a time at its first miss
  (`GET /translate/<lang>?last_refresh=&namespace=`, one request shared by concurrent
  callers), and only a string the dictionary lacks is POSTed. A failed load is not retried:
  the misses then POST one by one. Off with custom handlers and for a `(namespace, lang)` the
  bundle covers. A POST answer in such a namespace is kept for the languages it serves only,
  not in the flat store, and the namespace is no longer refetched in full after a burst of
  misses (the default namespace still is).
- `Config.MaxNamespaces` (default 1000): the lazily loaded namespaces form an LRU; the least
  recently used one is dropped with its ETags and loaded again at its next miss.
- `(*Client).LoadNamespace(ctx, namespace, languages...)`: loads a namespace ahead of time,
  or refreshes it (ETag revalidation). The default namespace is refetched into the flat
  store; another namespace defaults to every supported language but the primary one.
- Usage analytics send the delta: each flush carries the keys recorded since the last
  successful one, each key is recorded once per UTC day, and a failed flush (error or
  `ok: false`) puts its entries back for the next one.

## 3.8.2

- Version bump only: aligned with the npm packages (core logs a refused key).

## 3.8.1

### Changed

- Updated tagline and description in the shared metadata.

## 3.8.0

- `Config.BundlePath`: the precompiled bundle of `docs/PROTOCOL.md` section 7.4. Point it
  at the directory the MCP `export_bundle` tool or `GET /translate/bundle` produced
  (`manifest.json` plus one `<namespace>/<lang>.json` per dictionary): `New` reads every
  dictionary the manifest lists into the store and `Init` skips the boot fetch of a namespace
  the manifest covers. Nothing else changes: a miss still POSTs and the refetch after a burst
  of misses still runs. A missing or malformed `manifest.json` is a configuration error from
  `New` / `Init`; a missing dictionary file is logged and its pair fetched as before. The pure
  rules `BundleCovers` and `MergeBundleWithStorage` (with `BundleManifest`, `BundleSeed`,
  `StoredSeed`, `BundleNamespaces`, `ReadBundleManifest`) replay
  `conformance/vectors/bundle-seed.json`.

## 3.7.0

No change in the port. The version tracks the JavaScript SDKs: 3.7.0 adds plurals, ordinals and
`select` choices (ICU MessageFormat, `docs/PROTOCOL.md` section 5.4). The port stores and returns
such a cell verbatim and does not render it yet.

## 3.6.1

First release of the Go port. The version tracks the JavaScript SDKs and the protocol
revision it implements: `docs/PROTOCOL.md` reference 3.3.0 (i18n-keyless-core 3.6.1).

- `i18nkeyless.Init` / `New`: a port of the node SDK in standard-library Go. One in-memory
  dictionary per language loaded at `Init` (`GET /translate/`), a blocking translate-on-miss
  (`T` never fails, `Translate` returns the error), at most 30 `POST /translate` in flight,
  concurrent misses of one key deduplicated, the missed namespaces refetched when the burst
  settles, `ETag` / `If-None-Match` replay, 10 s timeout, 3 attempts with 500 ms and 1500 ms
  backoff, no retry on 4xx, never throws, never clears a stored translation.
- Per-call options: `WithContext`, `WithNamespace`, `WithReplace` / `WithReplaceOrdered`,
  `WithForceTemporary`, `WithOriginLanguage`, `WithUnpersistedNamespace`.
- Custom handlers (`HandleTranslate`, `GetAllTranslationsForAllLanguages`,
  `SendTranslationsUsage`), a self-hosted `APIURL`, or the official service.
- Usage analytics on the node rules: recorded on every call, sent at most once every 10 s,
  cumulative map, `FlushUsage` for scripts, `DisableUsage` to switch off.
- Identity: `sdk: go` (a server label, counted by connection), `Version: 3.6.1`, no
  `unique_id`.
- Pure helpers exported for the conformance vectors: `StorageKeyFor`, `QueueIDFor`,
  `ApplyReplace`, `ResolveNamespace`, `ResolveOriginLanguage`, `BuildDictionaryURL`,
  `EtagCacheKey`, `IsRetryableStatus`, `DecideStatus`, `DelayAfter`, `IsServerRuntime`,
  `ResolveLang`, `ToAppStoreLocale`, `AvailableLangs`.
