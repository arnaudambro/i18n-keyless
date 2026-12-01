import {
  HandleTranslateFunction,
  I18nKeylessAllTranslationsResponse,
  Lang,
  TranslationsUsage,
  PrimaryLang,
  SendTranslationsUsageFunction,
  BundleConfig,
} from "i18n-keyless-core";

/**
 * Re-exported from core rather than redeclared: the implementation consumes core's types, so
 * a local copy silently drops options (it used to lack `replace` and `originLanguage`).
 */
export type { TranslationOptions, I18nKeylessRequestBody, I18nKeylessAllTranslationsResponse } from "i18n-keyless-core";

export type Translations = Record<string, string>;

export interface I18nKeylessNodeConfig {
  /**
   * The API key for the i18n-keyless API
   *
   * contact @ambroselli_io on X/Twitter or by mail at arnaud.ambroselli.io@gmail.com for getting one
   */
  API_KEY: string;
  /**
   * Your own API URL for the i18n-keyless API
   *
   * You'll need to implement two routes on your server
   * - GET /translate/:lang
   * - POST /translate -- with a body of { key: string }
   */
  API_URL?: string; // Optional - will default to https://api.i18n-keyless.com
  /**
   * The languages config
   *
   * primary: the language used by the developer
   * supported: the languages supported for the user
   */
  languages: {
    /**
     * the language used by the developer
     */
    primary: PrimaryLang;
    /**
     * the languages supported for the user.
     * We support the 50 App Store localizations — see `AVAILABLE_LANGS`.
     *
     * If you need more, please reach out to @ambroselli_io on X/Twitter or by mail at arnaud.ambroselli.io@gmail.com
     */
    supported: Lang[];
  };
  /**
   * The default namespace applied to every translation that doesn't pass its own
   * `namespace`. Translations are fetched per namespace, so the backend only returns the
   * namespace actually requested. Defaults to "default".
   */
  defaultNamespace?: string;
  /**
   * How many namespaces other than `defaultNamespace` the process keeps in memory. Default
   * `1000`.
   *
   * Those namespaces are loaded lazily, one language at a time: the first miss of
   * `(namespace, lang)` downloads that dictionary once (`GET /translate/<lang>?namespace=…`)
   * and every later call in it is served from memory — one request for a whole product page
   * or user profile instead of one `POST /translate` per string. When more namespaces than
   * this are in memory, the least recently used one is dropped and downloaded again on its
   * next miss, so high-cardinality namespaces (one per user, per product, per discussion)
   * cannot grow the process without limit. `Infinity` keeps them all.
   */
  maxNamespaces?: number;
  addMissingTranslations?: true;
  /**
   * The precompiled bundle: dictionaries exported at build time (`manifest.json` plus one
   * `<namespace>/<lang>.json` per dictionary, from the MCP `export_bundle` tool or
   * `GET /translate/bundle`). On a server there is no per-language code splitting to gain —
   * every language is loaded either way — so the point is zero dictionary requests at boot:
   * every `(namespace, lang)` the manifest lists is seeded into the store, and the boot
   * fetch of `defaultNamespace` is skipped once the manifest covers it. A key `init` never
   * seeds still misses and POSTs as usual.
   *
   * `load` may return the parsed JSON, or the module of a dynamic `import()` of the file
   * (`{ default: dictionary }`), either directly or as a promise of either:
   * `load: (ns, lang) => import(\`./i18n-keyless/${ns}/${lang}.json\`)`.
   */
  bundle?: BundleConfig;
  /**
   * called right after the store is initialized, maybe to hide screensplash. or init specific default langauge for dayjs, or whatever
   */
  onInit?: (lang: Lang) => void;
  /**
   * if true, all the logs will be displayed in the console
   */
  debug?: boolean;
  /**
   * if this function exists, it will be called instead of the API call
   * if this function doesn't exist, the default behavior is to call the API
   * therefore you would need either to
   * - use this `handleTranslate` function to handle the translation with your own API
   * - not use this `handleTranslate` function, and use the built in API call with API_KEY filled
   * - not use this `handleTranslate` function nor API_KEY key, and provide your own API_URL
   */
  handleTranslate?: HandleTranslateFunction;
  /**
   * if this function exists, it will be called instead of the API call
   * if this function doesn't exist, the default behavior is to call the API, with the API_KEY
   * therefore you need either to
   * - use this `getAllTranslationsForAllLanguages` function to handle the translation with your own API
   * - not use this `getAllTranslationsForAllLanguages` function, and use the built in API call with the API_KEY filled
   * - not use this `getAllTranslationsForAllLanguages` function nor API_KEY key, and provide your own API_URL
   */
  getAllTranslationsForAllLanguages?: () => Promise<I18nKeylessAllTranslationsResponse>;
  /**
   * if this function exists, it will be called instead of the API call
   * if this function doesn't exist, the default behavior is to call the API, with the API_KEY
   * therefore you need either to
   * - use this `sendTranslationsUsage` function to handle the translation with your own API
   * - not use this `sendTranslationsUsage` function, and use the built in API call with the API_KEY filled
   * - not use this `sendTranslationsUsage` function nor API_KEY key, and provide your own API_URL
   */
  sendTranslationsUsage?: SendTranslationsUsageFunction;
}

export interface I18nKeylessNodeStore {
  /**
   * the last refresh of the translations, to only fetch the new ones if any
   */
  lastRefresh: string | null;
  /**
   * the translations of `defaultNamespace` (and of the precompiled bundle), one flat map per
   * language. The other namespaces live in their own buckets, loaded lazily and bounded by
   * `maxNamespaces`.
   */
  translations: Record<Lang, Translations>;
  /**
   * the usage not sent yet, keyed by namespace: `{ "<namespace>": { "key__context": date } }`,
   * default under "default". Emptied by every successful usage POST (only the delta travels).
   */
  translationsUsageByNamespace: Record<string, TranslationsUsage>;
  /**
   * i18n-keyless' config
   */
  config: I18nKeylessNodeConfig;
}

