import {
  type Lang,
  type TranslationOptions,
  type I18nKeylessRequestBody,
  type BundleConfig,
  resolveOriginLanguage,
  resolveMessageFormat,
  hasRequestedFormat,
  formatTranslation,
  AVAILABLE_LANGS,
  DEFAULT_NAMESPACE,
  I18nKeylessAllTranslationsResponse,
  type I18nKeylessResponse,
  buildDictionaryUrl,
  api,
  identityHeaders,
  setSdkRuntime,
  bundleCovers,
  bundleNamespaces,
  loadBundleSeed
} from "i18n-keyless-core";
import { I18nKeylessNodeConfig, I18nKeylessNodeStore, Translations } from "./types.ts";
import packageJson from "./package.json" with { type: "json" };
import { I18nKeylessTranslationsUsageRequestBody, SendTranslationsUsageFunction } from "i18n-keyless-core/types";

/**
 * An empty translations bucket for every supported language. Derived from
 * `AVAILABLE_LANGS` so adding a language to core never leaves this map behind.
 */
function emptyTranslationsByLang(): I18nKeylessNodeStore["translations"] {
  return Object.fromEntries(AVAILABLE_LANGS.map((lang) => [lang, {}])) as I18nKeylessNodeStore["translations"];
}

const store: I18nKeylessNodeStore = {
  translations: emptyTranslationsByLang(),
  translationsUsageByNamespace: {},
  lastRefresh: "",
  config: {
    API_KEY: "",
    languages: {
      primary: "fr",
      supported: ["fr"]
    }
  }
};

/**
 * Fetches all translations
 * @param store - The translation store
 * @returns Promise resolving to the translation response or void if failed
 */
/**
 * ETags of the all-languages dictionaries fetched by this process, keyed by namespace.
 * Replayed as `If-None-Match`: an unchanged namespace answers `304` with no body over a
 * stable, cache-friendly URL. In-memory only — after a restart the first fetch is a 200.
 */
const dictionaryEtags = new Map<string, string>();

export async function getAllTranslationsForAllLanguages(
  namespace?: string
): Promise<I18nKeylessAllTranslationsResponse | void> {
  const config = store.config;
  const lastRefresh = store.lastRefresh;
  if (!config.API_KEY) {
    console.error("i18n-keyless: No config found");
    return;
  }
  // if (config.languages.primary === targetLanguage) {
  //   return;
  // }

  // Omit the default namespace from the query so existing (non-namespaced) installs keep
  // hitting the exact same URL.
  const namespaceQuery =
    namespace && namespace !== DEFAULT_NAMESPACE ? `&namespace=${encodeURIComponent(namespace)}` : "";
  const etagKey = namespace || DEFAULT_NAMESPACE;
  const etag = dictionaryEtags.get(etagKey);
  // With an ETag in hand, freshness travels in the If-None-Match header and last_refresh
  // leaves the URL — the URL becomes stable, so shared HTTP caches can hold it.
  const query = etag
    ? namespaceQuery
      ? `?${namespaceQuery.slice(1)}`
      : ""
    : `?last_refresh=${lastRefresh}${namespaceQuery}`;
  try {
    const response = config.getAllTranslationsForAllLanguages
      ? await config.getAllTranslationsForAllLanguages()
      : await api
          .fetchAllTranslationsForAllLanguages(`${config.API_URL || "https://api.i18n-keyless.com"}/translate/${query}`, {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${config.API_KEY}`,
              Version: packageJson.version,
              ...identityHeaders(),
              ...(etag ? { "If-None-Match": etag } : {})
            }
          })
          .then((res) => res as I18nKeylessAllTranslationsResponse);

    if (response.notModified) {
      // Nothing changed server-side: keep the in-memory dictionaries as they are.
      return;
    }

    if (!response.ok) {
      throw new Error(response.error);
    }

    if (response.etag) {
      dictionaryEtags.set(etagKey, response.etag);
    }

    if (response.message) {
      console.warn("i18n-keyless: ", response.message);
    }

    return response;
  } catch (error) {
    console.error("i18n-keyless: fetch all translations error:", error);
  }
}

/**
 * Send the translations usage to i18n-keyless API
 *
 * This is used to clean up the translations database
 * and to avoid paying for translations that are not used anymore
 *
 * It's called on lib initialization
 * and everytime the language is set
 * @param translationsUsage - The translations usage
 * @param store - The translation store
 * @returns Promise resolving to the translation response or void if failed
 */
export async function sendTranslationsUsageToI18nKeyless(): Promise<{ ok: boolean; message: string } | void> {
  const config = store.config;
  if (!config.API_KEY) {
    console.error("i18n-keyless: No config found");
    return;
  }
  // Only the delta travels: the pending map is taken now and replaced by an empty one, so a
  // key recorded while this POST is in flight waits for the next one. On failure the taken
  // entries go back (see `restorePendingUsage`), so nothing is lost.
  const translationsUsageByNamespace = store.translationsUsageByNamespace;
  if (Object.keys(translationsUsageByNamespace).length === 0) {
    return;
  }
  store.translationsUsageByNamespace = {};
  const requestBody: I18nKeylessTranslationsUsageRequestBody = {
    primaryLanguage: config.languages.primary,
    translationsUsageByNamespace
  };
  let sent = false;
  try {
    const response = config.sendTranslationsUsage
      ? await config.sendTranslationsUsage(translationsUsageByNamespace.default ?? {})
      : await api
          .postLastUsedTranslations(
            `${config.API_URL || "https://api.i18n-keyless.com"}/translate/last-used-translations`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${config.API_KEY}`,
                // This route is counted like any other, so it must be labelled like any
                // other. It used to carry no identity header at all.
                ...identityHeaders(),
                Version: packageJson.version
              },
              body: JSON.stringify(requestBody)
            }
          )
          .then((res) => res as ReturnType<NonNullable<SendTranslationsUsageFunction>>);

    if (response.message) {
      console.warn("i18n-keyless: ", response.message);
    }
    sent = !!response?.ok;

    return response;
  } catch (error) {
    console.error("i18n-keyless: send translations usage error:", error);
  } finally {
    if (!sent) {
      restorePendingUsage(translationsUsageByNamespace);
    }
  }
}

/**
 * Puts the entries of a failed usage POST back into the pending map, without overwriting a
 * date recorded since (a newer date for the same key is the one to send).
 */
function restorePendingUsage(failed: Record<string, Record<string, string>>) {
  for (const [namespace, bucket] of Object.entries(failed)) {
    const pending = (store.translationsUsageByNamespace[namespace] ??= {});
    for (const [key, date] of Object.entries(bucket)) {
      if (!pending[key] || pending[key] < date) {
        pending[key] = date;
      }
    }
  }
}

/**
 * The keys already recorded today, `namespace + "\0" + storageKey`. Only one date per key per
 * day is worth sending, and this set is what stops a hot key from re-entering the pending map
 * on every call. It is emptied when the UTC day changes, so it never holds more than one
 * day of keys.
 */
const usageRecordedToday = new Set<string>();
let usageRecordedDay = "";

/** Records the use of a key today. Returns true when it is new for today (so a flush is due). */
function recordUsage(namespace: string, storageKey: string): boolean {
  const today = new Date().toISOString().split("T")[0];
  if (today !== usageRecordedDay) {
    usageRecordedToday.clear();
    usageRecordedDay = today;
  }
  const id = `${namespace}\u0000${storageKey}`;
  if (usageRecordedToday.has(id)) {
    return false;
  }
  usageRecordedToday.add(id);
  (store.translationsUsageByNamespace[namespace] ??= {})[storageKey] = today;
  return true;
}

/**
 * Keeps only the entries that name a language we know.
 *
 * A custom `handleTranslate` is free to return whatever it wants, and it must not grow
 * phantom entries in the store.
 */
function knownLanguagesOnly(
  translationByLang?: Partial<Record<Lang, string>>
): Partial<Record<Lang, string>> {
  const known: Partial<Record<Lang, string>> = {};
  if (!translationByLang) {
    return known;
  }
  for (const lang of Object.keys(translationByLang) as Lang[]) {
    const value = translationByLang[lang];
    // The API answers with the stored row: its flat `id` is the numeric row id, not the
    // Indonesian cell. Anything that is not a non-empty string is not a translation.
    if (typeof value !== "string" || !value || !AVAILABLE_LANGS.includes(lang)) {
      continue;
    }
    known[lang] = value;
  }
  return known;
}

/**
 * Merges a translation into the flat store (`defaultNamespace`, the bundle, `handleTranslate`)
 * for every language the API returned. Two namespaces of the flat store sharing the exact same
 * source text share one cache entry.
 */
function cacheTranslation(translationKey: string, translationByLang?: Partial<Record<Lang, string>>) {
  const normalized = knownLanguagesOnly(translationByLang);
  for (const lang of Object.keys(normalized) as Lang[]) {
    // Every known language has a bucket from boot, and `knownLanguagesOnly` keeps only those.
    store.translations[lang] = { ...store.translations[lang], [translationKey]: normalized[lang]! };
  }
}

/*
 * Lazy namespaces.
 *
 * `init` loads `defaultNamespace` only. Every other namespace (one per product, per user,
 * per discussion: thousands of them) used to cost one awaited `POST /translate` per string,
 * per process — after every restart or deploy — and to stay in memory forever.
 *
 * Now each of them gets a bucket, loaded one language at a time: the first miss of
 * `(namespace, lang)` downloads that dictionary once (`GET /translate/<lang>?namespace=…`,
 * deduplicated while in flight) and later calls are served from memory. Only the languages
 * actually served are held. The buckets form an LRU bounded by `maxNamespaces`: the least
 * recently used one is dropped with its ETags, and downloaded again at its next miss.
 */

export const DEFAULT_MAX_NAMESPACES = 1000;

type NamespaceBucket = {
  /** The languages whose dictionary was fetched (or whose fetch failed: never retried). */
  loaded: Set<Lang>;
  translations: Partial<Record<Lang, Translations>>;
  etags: Partial<Record<Lang, string>>;
};

/** Insertion order is the LRU order: a touched bucket is moved to the end. */
const namespaceBuckets = new Map<string, NamespaceBucket>();
/** In-flight dictionary loads, keyed `namespace + "\0" + lang`. */
const namespaceLoads = new Map<string, Promise<void>>();

/** The namespace `init` loads into the flat store. Never lazy, never evicted. */
function isBootNamespace(namespace: string): boolean {
  return namespace === (store.config.defaultNamespace || DEFAULT_NAMESPACE);
}

function maxNamespaces(): number {
  const max = store.config.maxNamespaces;
  return typeof max === "number" && max >= 1 ? max : DEFAULT_MAX_NAMESPACES;
}

/** Returns the bucket of a namespace (creating it when asked) and marks it most recently used. */
function touchBucket(namespace: string, create: true): NamespaceBucket;
function touchBucket(namespace: string, create?: false): NamespaceBucket | undefined;
function touchBucket(namespace: string, create = false): NamespaceBucket | undefined {
  let bucket = namespaceBuckets.get(namespace);
  if (bucket) {
    namespaceBuckets.delete(namespace);
  } else if (create) {
    bucket = { loaded: new Set(), translations: {}, etags: {} };
  } else {
    return undefined;
  }
  namespaceBuckets.set(namespace, bucket);
  const max = maxNamespaces();
  while (namespaceBuckets.size > max) {
    const oldest = namespaceBuckets.keys().next().value as string;
    namespaceBuckets.delete(oldest);
  }
  return bucket;
}

/**
 * The stored translation of a key: the namespace bucket first, then the flat store (which
 * holds `defaultNamespace`, the bundle and the `handleTranslate` answers).
 */
function lookupStored(namespace: string, lang: Lang, translationKey: string): string | undefined {
  if (!isBootNamespace(namespace)) {
    const fromBucket = touchBucket(namespace)?.translations[lang]?.[translationKey];
    if (fromBucket) {
      return fromBucket;
    }
  }
  return store.translations[lang]?.[translationKey];
}

/** Caches one translation in a namespace bucket. */
function cacheInBucket(namespace: string, lang: Lang, translationKey: string, text: string) {
  const bucket = touchBucket(namespace, true);
  (bucket.translations[lang] ??= {})[translationKey] = text;
}

/**
 * Caches a `POST /translate` answer: into the flat store for `defaultNamespace`, otherwise
 * into the namespace bucket for the languages that bucket already holds (the caller adds
 * its own language: see `awaitForTranslationFn`). Holding all 48 languages of every
 * user-generated string is what made the process grow.
 */
function cachePostAnswer(namespace: string, translationKey: string, translationByLang?: Partial<Record<Lang, string>>) {
  if (isBootNamespace(namespace)) {
    cacheTranslation(translationKey, translationByLang);
    return;
  }
  const bucket = namespaceBuckets.get(namespace);
  if (!bucket) {
    return;
  }
  const normalized = knownLanguagesOnly(translationByLang);
  for (const lang of bucket.loaded) {
    const text = normalized[lang];
    if (text) {
      (bucket.translations[lang] ??= {})[translationKey] = text;
    }
  }
}

/**
 * True when a miss of `(namespace, lang)` should load that dictionary before it POSTs: the
 * official or self-hosted API (not custom handlers), a namespace other than
 * `defaultNamespace`, not covered by the precompiled bundle, and not loaded yet.
 */
function canLoadLazily(namespace: string, lang: Lang): boolean {
  return isLazyNamespace(namespace, lang) && !namespaceBuckets.get(namespace)?.loaded.has(lang);
}

/** True when `(namespace, lang)` is served by a lazily loaded bucket at all (loaded or not). */
function isLazyNamespace(namespace: string, lang: Lang): boolean {
  const config = store.config;
  if (!config.API_KEY || config.handleTranslate || config.getAllTranslationsForAllLanguages) {
    return false;
  }
  return !isBootNamespace(namespace) && !bundleCovers(config.bundle?.manifest, namespace, lang);
}

/**
 * Downloads the dictionary of `(namespace, lang)` into its bucket, once: concurrent callers
 * share one request. A failed load marks the language as loaded anyway — the misses of that
 * namespace then POST one by one, as before — so an API outage never turns every miss into
 * a GET plus a POST.
 */
function loadNamespaceLanguage(namespace: string, lang: Lang): Promise<void> {
  const loadId = `${namespace}\u0000${lang}`;
  const inFlight = namespaceLoads.get(loadId);
  if (inFlight) {
    return inFlight;
  }
  const load = (async () => {
    const config = store.config;
    const etag = namespaceBuckets.get(namespace)?.etags[lang];
    const url = buildDictionaryUrl({ apiUrl: config.API_URL, targetLanguage: lang, lastRefresh: "", namespace, etag });
    let response: I18nKeylessResponse | undefined;
    try {
      response = (await api.fetchTranslationsForOneLanguage(url, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.API_KEY}`,
          Version: packageJson.version,
          ...identityHeaders(),
          ...(etag ? { "If-None-Match": etag } : {})
        }
      })) as I18nKeylessResponse;
    } catch (error) {
      response = { ok: false, error: String(error) } as I18nKeylessResponse;
    }
    const bucket = touchBucket(namespace, true);
    bucket.loaded.add(lang);
    if (response?.notModified) {
      return;
    }
    if (!response?.ok) {
      console.error(`i18n-keyless: could not load namespace "${namespace}" in "${lang}":`, response?.error);
      return;
    }
    if (response.etag) {
      bucket.etags[lang] = response.etag;
    }
    if (response.message) {
      console.warn("i18n-keyless: ", response.message);
    }
    bucket.translations[lang] = { ...bucket.translations[lang], ...(response.data?.translations ?? {}) };
  })();
  namespaceLoads.set(loadId, load);
  load.then(
    () => namespaceLoads.delete(loadId),
    () => namespaceLoads.delete(loadId)
  );
  return load;
}

/**
 * Loads a namespace into memory ahead of time, so its first calls answer without a request.
 *
 * - `defaultNamespace`: downloads every language again (one `GET /translate/`) and merges it,
 *   which also refreshes a long-running process with the edits made on the dashboard.
 * - any other namespace: one `GET /translate/<lang>?namespace=…` per language, in parallel.
 *   A language already in memory is revalidated with its ETag (a `304` costs no body), so
 *   this also refreshes a namespace. Pass the languages you serve; by default every
 *   supported language except the primary one (whose text is the key itself).
 *
 * Never rejects: a failed load is logged, and the misses of that namespace POST as before.
 */
export async function loadNamespace(namespace: string, languages?: Lang[]): Promise<void> {
  const config = store.config;
  if (!config.API_KEY) {
    console.error("i18n-keyless: No config found");
    return;
  }
  if (isBootNamespace(namespace)) {
    const response = await getAllTranslationsForAllLanguages(config.defaultNamespace);
    if (response?.ok) {
      mergeIntoFlatStore(response.data.translations);
    }
    return;
  }
  const targets = (languages ?? config.languages.supported.filter((lang) => lang !== config.languages.primary)).filter(
    (lang) => AVAILABLE_LANGS.includes(lang) && isLazyNamespace(namespace, lang)
  );
  await Promise.all(targets.map((lang) => loadNamespaceLanguage(namespace, lang)));
}

/** Merges an all-languages payload into the flat store, skipping unknown languages. */
function mergeIntoFlatStore(translations: I18nKeylessAllTranslationsResponse["data"]["translations"]) {
  for (const lang of Object.keys(translations) as Lang[]) {
    if (!AVAILABLE_LANGS.includes(lang)) {
      continue;
    }
    store.translations[lang] = { ...store.translations[lang], ...translations[lang] };
  }
}

/**
 * Usage is flushed on a debounce instead of on every newly-seen key: a server rendering a
 * page with hundreds of keys would otherwise POST the (cumulative) usage map once per key,
 * which is what rate limits the process. One POST per window carries every key recorded
 * since the last successful one (the delta, not the whole history).
 */
const USAGE_FLUSH_DEBOUNCE_MS = 10_000;
let usageFlushTimeout: ReturnType<typeof setTimeout> | null = null;
function scheduleTranslationsUsageFlush() {
  if (usageFlushTimeout) {
    return;
  }
  usageFlushTimeout = setTimeout(() => {
    usageFlushTimeout = null;
    sendTranslationsUsageToI18nKeyless();
  }, USAGE_FLUSH_DEBOUNCE_MS);
  // Never keep the process alive just to report analytics (scripts, serverless).
  (usageFlushTimeout as unknown as { unref?: () => void }).unref?.();
}

// No `queue.on("empty")` refetch here: that map is only fed by core's `translateKey`, which
// this package never calls (the awaitForTranslation* functions POST directly and cache the
// answer).

/**
 * Seeds the store from the precompiled bundle (docs/PROTOCOL.md, section 7.4): every
 * `(namespace, lang)` the manifest lists is loaded and merged into the flat per-language
 * maps. The store has no namespace dimension, so several namespaces merge into the same
 * map — the existing model, unchanged by the bundle. A language `AVAILABLE_LANGS` does not
 * include is skipped, same as the boot fetch. The cursor is not stored: the node SDK never
 * stores one (see the comment at the end of `init`).
 */
async function seedFromBundle(bundle: BundleConfig): Promise<void> {
  const namespaces = bundleNamespaces(bundle.manifest);
  await Promise.all(
    namespaces.flatMap((namespace) => {
      const languages = bundle.manifest.namespaces[namespace]?.languages ?? [];
      return languages
        .filter((lang): lang is Lang => AVAILABLE_LANGS.includes(lang as Lang))
        .map(async (lang) => {
          const seed = await loadBundleSeed(bundle, namespace, lang);
          if (!seed) {
            return;
          }
          store.translations[lang] = { ...store.translations[lang], ...seed.translations };
        });
    })
  );
}

/**
 * True when the manifest covers `namespace` in at least one language, meaning `init` can
 * skip the boot fetch of that namespace: `seedFromBundle` already merged every dictionary
 * the manifest has for it.
 */
function bundleCoversNamespace(bundle: BundleConfig | undefined, namespace: string): boolean {
  if (!bundle || !bundleNamespaces(bundle.manifest).includes(namespace)) {
    return false;
  }
  const languages = bundle.manifest.namespaces[namespace]?.languages ?? [];
  return languages.some((lang) => bundleCovers(bundle.manifest, namespace, lang));
}

export async function init(newConfig: I18nKeylessNodeConfig): Promise<I18nKeylessNodeConfig> {
  if (!newConfig.languages) {
    throw new Error("i18n-keyless: languages is required");
  }
  if (!newConfig.languages.primary) {
    throw new Error("i18n-keyless: primary is required");
  }
  if (!newConfig.getAllTranslationsForAllLanguages || !newConfig.handleTranslate) {
    if (!newConfig.API_KEY) {
      if (!newConfig.API_URL) {
        throw new Error(
          "i18n-keyless: you didn't provide an API_KEY nor an API_URL nor a handleTranslate + getAllTranslationsForAllLanguages function. You need to provide one of them to make i18n-keyless work"
        );
      }
    }
  }
  newConfig.addMissingTranslations = true;
  store.config = newConfig;
  store.config.onInit?.(newConfig.languages.primary);

  // A server sends no `unique_id`: the API counts it by source IP, which it cannot shape.
  // Any id this process invented would be wrong in one direction or the other — a fresh one
  // per boot inflates the count, a pinned one collapses a fleet to a single billed user.
  // The `sdk` header tells the API to count this request that way.
  setSdkRuntime("node");

  // Precompiled bundle (docs/PROTOCOL.md, section 7.4): seed every dictionary it ships
  // before deciding whether the boot fetch is still needed.
  if (newConfig.bundle) {
    await seedFromBundle(newConfig.bundle);
  }

  // Boot fetch must target the configured namespace, otherwise a project using
  // `defaultNamespace` boots with the (empty) "default" namespace and every key misses.
  // Skipped entirely when the bundle already covers that namespace: `seedFromBundle` above
  // already merged everything it has for it.
  const defaultNamespace = newConfig.defaultNamespace || DEFAULT_NAMESPACE;
  if (!bundleCoversNamespace(newConfig.bundle, defaultNamespace)) {
    const response = await getAllTranslationsForAllLanguages(newConfig.defaultNamespace);
    if (response?.ok) {
      // Merge rather than assign, so the per-language buckets survive.
      mergeIntoFlatStore(response.data.translations);
      // `lastRefresh` is deliberately NOT stored: it's global here while fetches are per
      // namespace, so reusing namespace A's timestamp for namespace B would silently drop
      // everything B had before it.
      //
      // The id the server echoes back is ignored: we sent our own, it is the same value, and
      // adopting a response's id would let a hiccup re-identify a stable process.
    }
  }

  return newConfig;
}

/** In-flight POSTs keyed by `namespace:key__context:originLanguage`, to dedup concurrent misses. */
const inFlightTranslations = new Map<string, Promise<Partial<Record<Lang, string>> | undefined>>();

/**
 * POSTs a missing key to the translation API and caches the result in the store, so the same
 * key never goes over the wire twice in the lifetime of the process.
 * @returns the translation for every language the API returned, or undefined
 */
async function fetchTranslationFromApi(
  key: string,
  translationKey: string,
  currentLanguage: Lang,
  options?: TranslationOptions
): Promise<Partial<Record<Lang, string>> | undefined> {
  const config = store.config;
  const debug = options?.debug;
  const namespace = options?.namespace || config.defaultNamespace || DEFAULT_NAMESPACE;

  const body: I18nKeylessRequestBody = {
    key,
    context: options?.context,
    // Omit the default namespace so the wire format is unchanged for non-namespaced use.
    namespace: namespace === DEFAULT_NAMESPACE ? undefined : namespace,
    forceTemporary: options?.forceTemporary,
    languages: config.languages.supported,
    primaryLanguage: config.languages.primary,
    // UGC flow: `key` is written in originLanguage; the backend keys the row by its
    // primary-language AI translation and keeps the raw key for originLanguage viewers.
    // The bulk-fetch dictionaries also index UGC rows by the raw key, so store lookups
    // keep working for every language (identity for originLanguage itself).
    originLanguage: resolveOriginLanguage(options, config),
    // The language this call renders: the API writes it first and answers without waiting
    // for the others, so the answer may hold only this language (and the primary one).
    priorityLanguage: currentLanguage,
    // `count` / `select`: the API writes ICU messages instead of plain text.
    ...resolveMessageFormat(options)
  };
  const apiUrl = config.API_URL || "https://api.i18n-keyless.com";
  const url = `${apiUrl}/translate`;

  if (debug) {
    console.log("i18n-keyless: Fetching translation from API:", { url, body });
  }

  // Type assertion for the expected API response structure
  type ApiResponse = {
    ok: boolean;
    data?: { translation: Partial<Record<Lang, string>> };
    error?: string;
    message?: string;
  };

  const response = await api
    .fetchTranslation(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.API_KEY}`,
        ...identityHeaders(),
        Version: packageJson.version
      },
      body: JSON.stringify(body)
    })
    .then((res) => res as ApiResponse);

  if (debug) {
    console.log("i18n-keyless: API response received:", response);
  }

  if (!response.ok) {
    // Throw an error if the API response indicates failure
    throw new Error(response.error || `i18n-keyless: API request failed for key "${key}"`);
  }

  if (response.message) {
    // Log any informational messages from the API
    console.warn("i18n-keyless: API message:", response.message);
  }

  // Feed the store, otherwise every later call for this key POSTs again — forever.
  cachePostAnswer(namespace, translationKey, response.data?.translation);

  return knownLanguagesOnly(response.data?.translation);
}

/**
 * Core logic for fetching/retrieving a translation asynchronously.
 * @param key - The text to translate
 * @param currentLanguage - The language to translate to
 * @param options - Optional parameters for the translation process
 * @returns Promise resolving to the translated string or the original key
 */
async function awaitForTranslationFn(
  key: string,
  currentLanguage: Lang,
  options?: TranslationOptions
): Promise<string> {
  const config = store.config;
  const translations = store.translations;
  const context = options?.context;
  const namespace = options?.namespace || config.defaultNamespace || DEFAULT_NAMESPACE;
  const debug = options?.debug;

  try {
    // Ensure config is initialized enough for either API call or custom handler
    if (!config.API_KEY && !config.handleTranslate) {
      throw new Error("i18n-keyless: config lacks API_KEY and handleTranslate. Cannot proceed.");
    }

    if (!key) {
      return "";
    }

    if (debug) {
      console.log("i18n-keyless: awaitForTranslationFn called with:", { key, currentLanguage, context, options });
    }

    const forceTemporaryLang = options?.forceTemporary?.[currentLanguage];
    const translationKey = context ? `${key}__${context}` : key;

    // Usage is keyed by namespace (default under "default"). Transient (unpersisted)
    // namespaces don't report usage at all (no bucket → never recorded/sent).
    if (!options?.unpersistedNamespace && recordUsage(namespace, translationKey)) {
      if (debug) {
        console.log(`i18n-keyless: usage of "${translationKey}" recorded for today`);
      }
      scheduleTranslationsUsageFlush();
    }

    // The language the key is already written in: the primary language, except for UGC
    // (originLanguage). When the current language is that one, the key renders as-is — no
    // store lookup and, above all, no API call. Same short-circuit as `getTranslationCore`
    // on the client, except that an explicit `forceTemporary` for that very language still
    // goes through, to keep registering the override. Usage is still recorded above, so the
    // backend doesn't prune keys that only ever render in their source language.
    // A `count` / `select` key is the other exception: its source-language cell holds the
    // forms the model wrote, so it looks the store up (and POSTs on a miss) in every language.
    const sourceLanguage = resolveOriginLanguage(options, config) ?? config.languages.primary;
    if (currentLanguage === sourceLanguage && !forceTemporaryLang && !resolveMessageFormat(options)) {
      if (debug) {
        console.log(`i18n-keyless: "${translationKey}" is already in "${currentLanguage}", returning it as-is`);
      }
      return formatTranslation(key, currentLanguage, options);
    }

    const translation = lookupStored(namespace, currentLanguage, translationKey);

    if (debug) {
      console.log("i18n-keyless: translation", translation);
    }
    // Return existing translation if found and not forced temporary — and, for a `count` /
    // `select` call, already in the ICU shape it asks for (else the API upgrades the row).
    if (translation && !forceTemporaryLang && hasRequestedFormat(translation, options)) {
      if (debug) {
        console.log(`i18n-keyless: Translation found in store for key: "${translationKey}"`);
      }
      return formatTranslation(translation, currentLanguage, options);
    }
    if (debug) {
      console.log(`i18n-keyless: Translation not found in store for key: "${translationKey}"`);
    }

    // Use custom handler if provided
    if (config.handleTranslate) {
      if (debug) {
        console.log(`i18n-keyless: Using handleTranslate for key: "${key}"`);
      }
      // Expect handleTranslate to manage its own errors/state updates
      const handlerResponse = await config.handleTranslate(key); // Pass only the key
      // Cache whatever the handler returned, so this key doesn't call it again on every render
      cacheTranslation(translationKey, handlerResponse?.data?.translation as Partial<Record<Lang, string>>);
      // Re-check store after custom handler, maybe it populated the translation
      const updatedTranslation = translations[currentLanguage]?.[translationKey];
      if (updatedTranslation) {
        if (debug) {
          console.log(`i18n-keyless: Translation found for key "${translationKey}" after handleTranslate`);
        }
        return formatTranslation(updatedTranslation, currentLanguage, options);
      }
      // If still not found after custom handler, return original key
      if (debug) {
        console.warn(`i18n-keyless: Translation for key "${translationKey}" still not found after handleTranslate.`);
      }
      return key;
    }

    // No custom handler, so `config.API_KEY` is set: the guard at the top of this try block
    // already threw when both were missing, and nothing awaited in between.

    // First miss in this (namespace, language): download its whole dictionary once, then
    // look again. Only a key the API does not have yet goes on to POST.
    if (!forceTemporaryLang && canLoadLazily(namespace, currentLanguage)) {
      await loadNamespaceLanguage(namespace, currentLanguage);
      const loaded = lookupStored(namespace, currentLanguage, translationKey);
      if (loaded && hasRequestedFormat(loaded, options)) {
        if (debug) {
          console.log(`i18n-keyless: Translation found after loading namespace "${namespace}": "${translationKey}"`);
        }
        return formatTranslation(loaded, currentLanguage, options);
      }
    }

    // Collapse concurrent misses of the same key: a server handling N simultaneous requests
    // would otherwise fire N identical POSTs before the first one comes back and fills the
    // store. `forceTemporary` calls are never shared (they carry a caller-specific value).
    const format = resolveMessageFormat(options);
    // The language is part of the key: the answer to a `priorityLanguage` POST may hold that
    // language only, so a caller serving another language must send its own.
    const dedupKey = `${namespace}:${currentLanguage}:${translationKey}:${options?.originLanguage ?? ""}:${format ? JSON.stringify(format) : ""}`;
    const canDedup = !options?.forceTemporary;
    let request = canDedup ? inFlightTranslations.get(dedupKey) : undefined;
    if (!request) {
      request = fetchTranslationFromApi(key, translationKey, currentLanguage, options);
      if (canDedup) {
        inFlightTranslations.set(dedupKey, request);
        // Both handlers, so a rejection here is never an unhandled one — callers still get
        // the rejection through their own `await request`.
        request.then(
          () => inFlightTranslations.delete(dedupKey),
          () => inFlightTranslations.delete(dedupKey)
        );
      }
    }
    const translationByLang = await request;

    // Return the fetched translation or the original key if not available for the current language
    const fetchedTranslation = translationByLang?.[currentLanguage];
    if (fetchedTranslation && !isBootNamespace(namespace)) {
      // The shared POST cached only the languages the bucket already held; add the one this
      // caller serves (another caller may have been waiting on the same POST in another).
      cacheInBucket(namespace, currentLanguage, translationKey, fetchedTranslation);
    }
    if (debug && !fetchedTranslation) {
      console.log(
        `i18n-keyless: Translation for lang "${currentLanguage}" not found in API response for key "${key}". Returning original key.`
      );
    }
    return formatTranslation(fetchedTranslation || key, currentLanguage, options);
  } catch (error) {
    // Log the specific error during translation attempt
    console.error(`i18n-keyless: Error during awaitForTranslationFn for key "${key}":`, error);
    // Re-throw the error to ensure the promise returned by this async function rejects
    throw error;
  }
}

/**
 * **MANDATORY AWAIT / PROMISE HANDLING REQUIRED IN NODE.JS**
 *
 * Asynchronously retrieves a translation for a key, fetching from the backend if necessary.
 * In a Node.js environment, failure to `await` this function inside a `try...catch` block
 * or attach a `.catch()` handler WILL lead to an unhandled promise rejection if an error
 * occurs during translation (e.g., network error, API error). This unhandled rejection
 * is designed to cause a **FATAL ERROR** and **CRASH** the Node.js process to prevent
 * silent failures. Ensure all calls are properly handled.
 *
 * Handling it IS honoured, though: a caller with a `try/catch` or a `.catch()` gets the
 * error and keeps running, so it can fall back to its own text. Only an ignored rejection
 * is fatal. (Until 3.2.0 the reverse was true: the wrapper returned a promise it had
 * already marked as handled, so ignoring the error was silent, while a correct `try/catch`
 * crashed the process anyway.)
 *
 * **Recommendation:** Use the `@typescript-eslint/no-floating-promises` lint rule.
 *
 * @param key - The text to translate
 * @param currentLanguage - The language to translate to
 * @param options - Optional parameters for the translation process
 * @returns A Promise resolving to the translated string, or the original key when the
 *          current language has no translation for it.
 * @throws An Error naming the key, with the underlying failure as its `cause`. Ignore it
 *         and the process crashes; catch it and you own the fallback.
 */
export const awaitForTranslationOrThrow = new Proxy(
  awaitForTranslationFn, // Target the named async function
  {
    apply(target, thisArg, args) {
      // Crashing on an ignored rejection is the point of this wrapper: a server that
      // cannot translate must fail loudly, not serve the wrong text and carry on.
      //
      // Which promise we hand back is what makes that work. A `.catch()` marks the promise
      // it is attached to as HANDLED. This used to attach a logger to the promise and then
      // return that same promise, which inverted both cases: the caller's promise counted
      // as handled, so ignoring it crashed nothing, while the logger's own re-throw built a
      // second, unreachable rejection that crashed even the callers who had written a
      // correct try/catch.
      //
      // So we return the DERIVED promise instead. It is the only one the caller holds, and
      // it is the one carrying the rejection:
      //   - the caller ignores it → nothing handles it → Node crashes the process,
      //   - the caller catches it → their handler runs → their own fallback is honoured.
      //
      // The guidance travels in the error rather than in a console.error, so the crash
      // report Node prints already says what failed and what to do about it.
      return (Reflect.apply(target, thisArg, args) as Promise<string>).catch((error: unknown) => {
        const original = error instanceof Error ? error.message : String(error);
        const guided = new Error(
          `i18n-keyless: FATAL: awaitForTranslationOrThrow failed for key "${String(args[0])}". ` +
            `Wrap the call in try/catch (or attach a .catch()) to handle it yourself, ` +
            `or leave it unhandled on purpose to crash this process. ` +
            `Original error: ${original}`
        );
        // `cause` by assignment, not the second constructor argument: this package is ES2020.
        (guided as Error & { cause?: unknown }).cause = error;
        throw guided;
      });
    }
  }
);

/**
 * Same lookup and the same POST as `awaitForTranslationOrThrow`, but never rejects.
 *
 * On a failed POST (network error, a not-ok API answer, or a custom `handleTranslate`
 * throw) it resolves to the key with `replace` applied — exactly what a miss already
 * returns when the API answers with no text for the current language. "Original" here
 * means the key as written: the primary-language text, or the origin-language text for a
 * UGC call carrying `originLanguage`.
 *
 * The failure is still logged: `awaitForTranslationFn` prints a `console.error` naming the
 * key before it re-throws, so wrong-language output stays visible even though nothing
 * rejects.
 *
 * It still has to be awaited, exactly like `awaitForTranslationOrThrow`: this package POSTs
 * directly, without a queue, so fire-and-forget calls hit the API's 429 rate limit.
 *
 * @param key - The text to translate
 * @param currentLanguage - The language to translate to
 * @param options - Optional parameters for the translation process
 * @returns A Promise resolving to the translated string, or the original key (with
 *          `replace` applied) when translation failed or no translation exists.
 */
export async function awaitForTranslationOrFallbackToOriginal(
  key: string,
  currentLanguage: Lang,
  options?: TranslationOptions
): Promise<string> {
  try {
    return await awaitForTranslationFn(key, currentLanguage, options);
  } catch {
    return formatTranslation(key, currentLanguage, options);
  }
}

/**
 * @deprecated since 3.5.0: use `awaitForTranslationOrThrow` (same behaviour) or
 * `awaitForTranslationOrFallbackToOriginal`. Removed in 4.0.0.
 */
export const awaitForTranslation = awaitForTranslationOrThrow;

export function getSupportedLanguages() {
  return store.config.languages.supported;
}
