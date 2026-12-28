# Changelog

## 3.11.0

- `POST /translate` sends `priorityLanguage`, the language of the call. The API translates it first and answers; the other languages are written in the background, so a miss returns in about the time of one translation. The key that shares concurrent misses of one string now includes the language, since the answer may hold the asked language only.

## 3.10.0

- The skill and the README now state the prices, the offline bundle, the human review and the self-hosted edition. `npx i18n-keyless-core init --sdk python` copies the skill into a project.

## 3.9.0

- Lazy namespaces: a namespace other than the default one is no longer one awaited
  `POST /translate` per string after every restart. The first miss of `(namespace, lang)`
  downloads that dictionary once (`GET /translate/<lang>?namespace=...`, shared by concurrent
  callers) and only a string still missing POSTs. A failed load is not retried. Custom
  handlers, the bundle, the primary language and `force_temporary` never load. A POST answer
  is cached only for the languages the namespace already loaded, and such a namespace is no
  longer refetched in every language after a miss.
- `max_namespaces` (default 1000): those namespaces form an LRU; the least recently used one
  is dropped with its ETags and loaded again at its next miss. The default namespace stays.
- `load_namespace(namespace, languages=None)`: loads a namespace ahead of time, or revalidates
  it with its ETag (default namespace: every language again). Never raises.
- Usage: only the delta travels. A key is recorded once per UTC day, `flush_usage()` sends the
  entries recorded since the last successful POST, and a failed POST keeps them for the next.

## 3.8.2

- Version bump only: aligned with the npm packages (core logs a refused key).

## 3.8.1

### Changed

- Updated tagline and description in the shared metadata.

## 3.8.0

- `bundle_path` (`Config.bundle_path`, or `init(bundle_path=...)`): the precompiled bundle of
  `docs/PROTOCOL.md` section 7.4. Point it at the directory the MCP `export_bundle` tool or
  `GET /translate/bundle` produced (`manifest.json` plus one `<namespace>/<lang>.json` per
  dictionary): `init()` reads every dictionary the manifest lists into the store and skips
  the boot fetch of a namespace the manifest covers. Nothing else changes: a miss still POSTs
  and the refetch after a batch of misses still runs. A missing or malformed `manifest.json`
  raises `BundleError` at `init()`; a missing dictionary file is logged and its pair fetched
  as before. The pure rules `bundle_covers` and `merge_bundle_with_storage` replay
  `conformance/vectors/bundle-seed.json`.

## 3.7.0

No change in the port. The version tracks the JavaScript SDKs: 3.7.0 adds plurals, ordinals and
`select` choices (ICU MessageFormat, `docs/PROTOCOL.md` section 5.4). The port stores and returns
such a cell verbatim and does not render it yet.

## 3.6.1

First release of the Python port. The version tracks the JavaScript SDKs and the protocol
revision it implements: `docs/PROTOCOL.md` reference 3.3.0+ (i18n-keyless-core 3.6.1).

- `i18n_keyless.init()`, `t()`, `t_or_raise()`: the node SDK's behaviour in Python. One
  in-memory store per language loaded by `GET /translate/` at init, a synchronous miss
  that POSTs `/translate` and returns the answer (read from `data.translation.languages`),
  concurrent misses of one key collapsed into one request, at most 30 in flight, a bulk
  refetch of the namespaces that missed once the batch drains, ETag replay (`304` keeps the
  store), the 10 s timeout and the 500 / 1500 ms backoff on network error, timeout, `429`,
  `5xx` and unparsable bodies, nothing ever raised by `t()`.
- Usage analytics on the node rules: recorded per call, POSTed on a 10 s debounce from a
  daemon thread, cumulative, `flush_usage()` for scripts.
- `sdk: python` (a server label, registered on the API), `Version: 3.6.1`, no `unique_id`.
- The three network modes: custom handlers, `api_url`, the official service.
- `resolve_lang`, `to_app_store_locale`, `AVAILABLE_LANGS`, `apply_replace`,
  `storage_key_for`: the pure rules, replayed against every conformance vector.
- Zero dependency, Python >= 3.9, typed (`py.typed`).
