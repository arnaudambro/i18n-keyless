package i18nkeyless

import (
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"
)

// Languages names the language the source texts are written in and the ones the project
// translates into.
type Languages struct {
	// Primary is the language your source texts are written in: one of the 48 codes. It is
	// set on the project by its first translation and is immutable afterwards.
	Primary string
	// Supported is every language the project serves, Primary included by convention. It is
	// sent on every translate request and the API stores it as the project's language list
	// (it replaces the previous one), so keep it complete.
	Supported []string
}

// Logger receives the port's warnings and errors, prefixed `i18n-keyless:`. The standard
// library's *log.Logger satisfies it; the default is log.Default().
type Logger interface {
	Printf(format string, v ...any)
}

// Config configures a Client. Three modes, in priority order (PROTOCOL.md section 2.2):
// custom handlers, a self-hosted APIURL, the official service.
type Config struct {
	// APIKey is your project's public key (https://i18n-keyless.com/#get-api-key), sent as
	// `Authorization: Bearer`. Required unless both HandleTranslate and
	// GetAllTranslationsForAllLanguages are set, or APIURL names a backend of your own.
	APIKey string
	// APIURL is the base URL of a self-hosted backend or proxy, without a trailing slash.
	// Empty means the official service.
	APIURL string
	// Languages is required: Primary, and Supported.
	Languages Languages
	// DefaultNamespace applies to every call that passes no WithNamespace. Empty means the
	// literal `default`.
	DefaultNamespace string
	// Debug logs every lookup and request.
	Debug bool
	// Logger receives warnings; nil means log.Default().
	Logger Logger
	// HTTPClient performs the requests; nil means http.DefaultClient. Timeouts are applied
	// per attempt by the port, so the client needs none of its own.
	HTTPClient *http.Client
	// DisableUsage switches usage analytics off (the "last used" dates the dashboard shows).
	DisableUsage bool
	// BundlePath is the directory of a precompiled bundle: `manifest.json` plus one
	// `<namespace>/<lang>.json` per dictionary, from the MCP `export_bundle` tool or
	// `GET /translate/bundle` (PROTOCOL.md section 7.4). New reads every dictionary the
	// manifest lists into the store, and Init skips the boot fetch of a namespace the manifest
	// covers. A key the bundle does not hold still misses and POSTs as usual. Empty means no
	// bundle; a missing or malformed manifest is a configuration error.
	BundlePath string
	// MaxNamespaces bounds the namespaces held in memory besides the default one (which Init
	// loads and which is never dropped). Every other namespace is loaded one language at a
	// time at its first miss; past the bound the least recently used one is dropped and
	// loaded again at its next miss. Values < 1 mean DefaultMaxNamespaces; pass a very large
	// value for no bound.
	MaxNamespaces int

	// HandleTranslate replaces `POST /translate` (mode 1). It receives the source text only
	// (no context, no namespace, no languages: the handler owns that knowledge) and returns
	// the translation of that text by language code; the map is cached for every known
	// language it names.
	HandleTranslate func(ctx context.Context, key string) (map[string]string, error)
	// GetAllTranslationsForAllLanguages replaces `GET /translate/` (mode 1): every language's
	// dictionary at once, keyed by language code then storage key.
	GetAllTranslationsForAllLanguages func(ctx context.Context) (map[string]map[string]string, error)
	// SendTranslationsUsage replaces the usage POST (mode 1). Like in every SDK it receives
	// the default namespace's bucket only.
	SendTranslationsUsage func(ctx context.Context, defaultBucket map[string]string) error
	// OnInit is called once, with the primary language, before the boot fetch.
	OnInit func(primary string)
}

// Client holds the in-memory dictionaries of one project and translates against them. It
// is safe for concurrent use from any number of goroutines.
type Client struct {
	cfg    Config
	apiURL string
	tr     *transport
	logger Logger
	// bundle is the manifest of Config.BundlePath, nil without one.
	bundle *BundleManifest

	mu sync.Mutex
	// translations is one flat map per language, keyed by storage key; no namespace
	// dimension, like the bulk fetch that feeds it at Init. Two namespaces sharing one source
	// text share one entry.
	translations map[string]map[string]string
	// etags remembers the ETag of every dictionary fetched by this process, keyed by
	// EtagCacheKey, and replays it as If-None-Match. In memory only: after a restart the
	// first fetch is a plain 200.
	etags map[string]string
	// usage is the pending usage map: namespace, then storage key, then the UTC date of its
	// last use, recorded since the last successful flush. A flush takes it and leaves an
	// empty one; a failed flush puts its entries back.
	usage map[string]map[string]string
	// usageToday holds the keys already recorded today (namespace + "\x00" + storage key), so
	// a hot key enters the pending map once a day; usageDay is the UTC day it is for.
	usageToday map[string]struct{}
	usageDay   string
	usageTimer *time.Timer
	// usageDebounce is the window one usage POST covers; tests shorten it.
	usageDebounce time.Duration
	// now is injectable so tests pin the usage date.
	now func() time.Time

	// sem bounds the translate requests in flight at once.
	sem chan struct{}
	// inflight dedupes concurrent misses of one storage key: followers await the leader's
	// POST instead of firing their own.
	inflight map[string]*flight
	// inflightCount and namespacesToFetch drive the refetch that follows a burst of misses:
	// when the last POST settles, every namespace that missed is fetched again in full, so
	// the store also holds what other namespaces and other processes translated meanwhile.
	inflightCount     int
	namespacesToFetch map[string]struct{}
	bg                sync.WaitGroup

	// buckets holds the lazily loaded namespaces (every one but the default namespace), and
	// lru orders them, most recently used at the front. nsLoads dedupes the in-flight
	// dictionary loads, keyed namespace + "\x00" + lang.
	buckets map[string]*namespaceBucket
	lru     *list.List
	nsLoads map[string]*nsLoad
}

// flight is one in-flight `POST /translate`, shared by every caller waiting for the same
// storage key.
type flight struct {
	done   chan struct{}
	byLang map[string]string
	err    error
}

// New validates the configuration and returns a client whose dictionaries are empty, or
// seeded from Config.BundlePath when one is set. Nothing leaves the process: use Init to
// also fetch the dictionaries.
func New(cfg Config) (*Client, error) {
	if cfg.Languages.Primary == "" {
		return nil, errors.New("i18n-keyless: primary is required")
	}
	if !IsLang(cfg.Languages.Primary) {
		return nil, fmt.Errorf("i18n-keyless: unknown primary language %q", cfg.Languages.Primary)
	}
	for _, lang := range cfg.Languages.Supported {
		if !IsLang(lang) {
			return nil, fmt.Errorf("i18n-keyless: unknown supported language %q", lang)
		}
	}
	if cfg.APIKey == "" && cfg.APIURL == "" && (cfg.HandleTranslate == nil || cfg.GetAllTranslationsForAllLanguages == nil) {
		return nil, errors.New("i18n-keyless: you didn't provide an APIKey nor an APIURL nor a HandleTranslate + GetAllTranslationsForAllLanguages function. You need to provide one of them to make i18n-keyless work")
	}
	var manifest *BundleManifest
	if cfg.BundlePath != "" {
		var err error
		if manifest, err = ReadBundleManifest(cfg.BundlePath); err != nil {
			return nil, err
		}
	}
	logger := cfg.Logger
	if logger == nil {
		logger = log.Default()
	}
	apiURL := cfg.APIURL
	if apiURL == "" {
		apiURL = DefaultAPIURL
	}
	c := &Client{
		cfg:               cfg,
		apiURL:            apiURL,
		tr:                newTransport(cfg.HTTPClient),
		logger:            logger,
		bundle:            manifest,
		translations:      map[string]map[string]string{},
		etags:             map[string]string{},
		usage:             map[string]map[string]string{},
		usageDebounce:     usageFlushDebounce,
		now:               time.Now,
		sem:               make(chan struct{}, maxConcurrentTranslations),
		inflight:          map[string]*flight{},
		namespacesToFetch: map[string]struct{}{},
		usageToday:        map[string]struct{}{},
		buckets:           map[string]*namespaceBucket{},
		lru:               list.New(),
		nsLoads:           map[string]*nsLoad{},
	}
	for _, lang := range AvailableLangs {
		c.translations[lang] = map[string]string{}
	}
	if manifest != nil {
		c.seedFromBundle(cfg.BundlePath, manifest)
	}
	return c, nil
}

// Init is New followed by the boot fetch: every language's dictionary of the default
// namespace, in one `GET /translate/`. A failed fetch is logged, never returned: the
// client starts empty and translates on miss, so an app boots even when the API is down.
// The error is a configuration error only. With Config.BundlePath the boot fetch is
// skipped when the manifest covers the default namespace: New already seeded it.
func Init(ctx context.Context, cfg Config) (*Client, error) {
	c, err := New(cfg)
	if err != nil {
		return nil, err
	}
	if cfg.OnInit != nil {
		cfg.OnInit(cfg.Languages.Primary)
	}
	// The boot fetch targets the configured namespace, otherwise a project using
	// DefaultNamespace would boot with the (empty) `default` one and every key would miss.
	namespace := ResolveNamespace("", cfg.DefaultNamespace)
	if bundleCoversNamespace(c.bundle, namespace) {
		c.debugf("namespace %s seeded from the bundle, boot fetch skipped", namespace)
		return c, nil
	}
	c.refetch(ctx, namespace)
	return c, nil
}

// maxConcurrentTranslations is the queue concurrency of every SDK: at most 30 translate
// requests in flight at once.
const maxConcurrentTranslations = 30

// usageFlushDebounce is the window one usage POST covers: a server rendering a page with
// hundreds of keys would otherwise POST once per key. One POST carries every key recorded
// since the last successful one (the delta, not the whole history).
const usageFlushDebounce = 10 * time.Second

// T returns the translation of key in lang, or the key itself when there is none, and
// never fails: a miss is sent to the API and answered in this call (dedupe and the 30-slot
// semaphore apply); a failed request is logged and the key is returned with the replace
// option applied. Use Translate to see the error.
//
// The key is returned as is, with no request, when lang is the language it is written in
// (the primary language, or WithOriginLanguage). The text is not trimmed: what you pass is
// what is stored.
func (c *Client) T(ctx context.Context, key, lang string, opts ...Option) string {
	text, err := c.Translate(ctx, key, lang, opts...)
	if err != nil {
		c.logf("%v", err)
	}
	return text
}

// Translate is T with the error: a failed `POST /translate` (network, a non-ok answer, a
// custom HandleTranslate that fails) is returned, together with the key as the text to
// render. An empty key returns "" and sends nothing.
func (c *Client) Translate(ctx context.Context, key, lang string, opts ...Option) (string, error) {
	o := applyOptions(opts)
	if key == "" {
		return "", nil
	}
	if c.cfg.APIKey == "" && c.cfg.HandleTranslate == nil && c.cfg.APIURL == "" {
		return o.replaced(key), errors.New("i18n-keyless: config lacks APIKey and HandleTranslate. Cannot proceed.")
	}
	if !IsLang(lang) {
		// The store has no bucket for an unknown code, and the API translates into the
		// configured languages only: asking would POST on every call and never fill anything.
		c.debugf("unknown language %q for key %q: returning the key", lang, key)
		return o.replaced(key), nil
	}
	primary := c.cfg.Languages.Primary
	namespace := ResolveNamespace(o.namespace, c.cfg.DefaultNamespace)
	storageKey := StorageKeyFor(key, o.context)
	c.recordUsage(namespace, storageKey, o.unpersisted)

	// The language the key is already written in: the primary language, except for UGC.
	// When lang is that one the key renders as is, with no lookup and no request, except
	// that an explicit forceTemporary for that very language still travels, to register
	// the override (the node rule; the client SDKs send nothing in that case).
	source := ResolveOriginLanguage(o.originLanguage, primary)
	if source == "" {
		source = primary
	}
	forced := o.forceTemporary[lang]
	if lang == source && forced == "" {
		return o.replaced(key), nil
	}
	if text := c.lookupStored(namespace, lang, storageKey); text != "" && forced == "" {
		return o.replaced(text), nil
	}

	if c.cfg.HandleTranslate != nil {
		byLang, err := c.cfg.HandleTranslate(ctx, key)
		if err != nil {
			return o.replaced(key), fmt.Errorf("i18n-keyless: HandleTranslate failed for key %q: %w", key, err)
		}
		c.cache(storageKey, byLang)
		if text := c.lookup(lang, storageKey); text != "" {
			return o.replaced(text), nil
		}
		return o.replaced(key), nil
	}

	// First miss in this (namespace, language): download its whole dictionary once, then
	// look again. Only a key the API does not have yet goes on to POST.
	if forced == "" && c.canLoadLazily(namespace, lang) {
		c.loadNamespaceLanguage(ctx, namespace, lang)
		if text := c.lookupStored(namespace, lang, storageKey); text != "" {
			return o.replaced(text), nil
		}
	}

	byLang, err := c.translateViaAPI(ctx, key, storageKey, namespace, lang, &o)
	if err != nil {
		return o.replaced(key), fmt.Errorf("i18n-keyless: translate failed for key %q: %w", key, err)
	}
	if text := byLang[lang]; text != "" {
		if !c.isBootNamespace(namespace) {
			// The shared POST cached only the languages the bucket already held; add the one
			// this caller serves (a follower may serve another language than the leader).
			c.cacheInBucket(namespace, lang, storageKey, text)
		}
		return o.replaced(text), nil
	}
	c.debugf("no %s translation in the API answer for key %q: returning the key", lang, key)
	return o.replaced(key), nil
}

// SupportedLanguages returns the configured supported languages.
func (c *Client) SupportedLanguages() []string {
	return append([]string(nil), c.cfg.Languages.Supported...)
}

// PrimaryLanguage returns the configured primary language.
func (c *Client) PrimaryLanguage() string {
	return c.cfg.Languages.Primary
}

// Close stops the usage timer without sending and waits for the background refetches. A
// script that wants its usage reported calls FlushUsage first.
func (c *Client) Close() {
	c.mu.Lock()
	if c.usageTimer != nil {
		c.usageTimer.Stop()
		c.usageTimer = nil
	}
	c.mu.Unlock()
	c.bg.Wait()
}

func (c *Client) lookup(lang, storageKey string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.translations[lang][storageKey]
}

// cache merges one translation into the store for every known language the answer names.
// A number, an empty string or an unknown code is not a translation and never enters the
// store (a custom handler is free to return anything).
func (c *Client) cache(storageKey string, byLang map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for lang, text := range byLang {
		if text == "" || !IsLang(lang) {
			continue
		}
		c.translations[lang][storageKey] = text
	}
}

// translateRequest is the `POST /translate` body (PROTOCOL.md section 4.1). A field whose
// value is absent is not serialised.
type translateRequest struct {
	Key             string            `json:"key"`
	Context         string            `json:"context,omitempty"`
	Namespace       string            `json:"namespace,omitempty"`
	ForceTemporary  map[string]string `json:"forceTemporary,omitempty"`
	Languages       []string          `json:"languages"`
	PrimaryLanguage string            `json:"primaryLanguage"`
	OriginLanguage  string            `json:"originLanguage,omitempty"`
	// PriorityLanguage is the language this call renders: the API writes it first and
	// answers without waiting for the others, so the answer may hold only this language
	// (and the primary one).
	PriorityLanguage string `json:"priorityLanguage"`
}

// translateResponse is the part of the answer this port reads: the row's `languages` map.
// The flat top-level keys are the v2 shape and cannot carry Indonesian (`id` is the numeric
// row id there), so they are never read.
type translateResponse struct {
	Data struct {
		Translation struct {
			Languages map[string]*string `json:"languages"`
		} `json:"translation"`
	} `json:"data"`
}

// translateViaAPI sends one miss and caches the answer, collapsing concurrent misses of the
// same storage key: a server handling N simultaneous requests would otherwise fire N
// identical POSTs before the first one fills the store. forceTemporary calls are never
// shared (they carry a caller-specific value). The origin language is part of the dedupe
// key because it changes what the API stores. The language is part of it too: the answer
// to a `priorityLanguage` POST may hold that language only, so a caller serving another
// language must send its own.
func (c *Client) translateViaAPI(ctx context.Context, key, storageKey, namespace, lang string, o *callOptions) (map[string]string, error) {
	dedupeKey := namespace + ":" + lang + ":" + storageKey + ":" + ResolveOriginLanguage(o.originLanguage, c.cfg.Languages.Primary)
	canDedupe := o.forceTemporary == nil

	c.mu.Lock()
	if canDedupe {
		if f, ok := c.inflight[dedupeKey]; ok {
			c.mu.Unlock()
			return c.await(ctx, f)
		}
	}
	f := &flight{done: make(chan struct{})}
	if canDedupe {
		c.inflight[dedupeKey] = f
	}
	c.inflightCount++
	// A lazily loaded namespace is not refetched after the burst: its bucket already holds
	// the dictionary of every language it serves (loaded just before this POST) plus the
	// POST answer, and a refetch of every language would fill the flat store with it, which
	// is what the bucket and its bound exist to avoid. LoadNamespace refreshes it on demand.
	if c.isBootNamespace(namespace) || !c.lazyEnabled() {
		c.namespacesToFetch[namespace] = struct{}{}
	}
	c.mu.Unlock()

	// The leader runs off the caller's goroutine so a cancelled caller does not abandon the
	// followers; Close waits for it, and for the refetch it may spawn.
	c.bg.Add(1)
	go func() {
		defer c.bg.Done()
		f.byLang, f.err = c.postTranslate(ctx, key, storageKey, namespace, lang, o)
		close(f.done)
		c.mu.Lock()
		if canDedupe {
			delete(c.inflight, dedupeKey)
		}
		c.inflightCount--
		var namespaces []string
		if c.inflightCount == 0 {
			for ns := range c.namespacesToFetch {
				namespaces = append(namespaces, ns)
			}
			c.namespacesToFetch = map[string]struct{}{}
		}
		c.mu.Unlock()
		// The burst is over: refetch what missed, in the background, off the caller's path.
		for _, ns := range namespaces {
			c.bg.Add(1)
			go func(ns string) {
				defer c.bg.Done()
				c.refetch(context.Background(), ns)
			}(ns)
		}
	}()
	return c.await(ctx, f)
}

func (c *Client) await(ctx context.Context, f *flight) (map[string]string, error) {
	select {
	case <-f.done:
		return f.byLang, f.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// postTranslate performs the `POST /translate`, bounded by the semaphore.
func (c *Client) postTranslate(ctx context.Context, key, storageKey, namespace, lang string, o *callOptions) (map[string]string, error) {
	select {
	case c.sem <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-c.sem }()

	body := translateRequest{
		Key:     key,
		Context: o.context,
		// The default namespace is omitted so the wire format is unchanged for projects that
		// use none (the API treats "no namespace" as the default).
		Namespace:       "",
		ForceTemporary:  o.forceTemporary,
		Languages:       c.cfg.Languages.Supported,
		PrimaryLanguage: c.cfg.Languages.Primary,
		OriginLanguage:  ResolveOriginLanguage(o.originLanguage, c.cfg.Languages.Primary),
		// The language the reader is waiting for (PROTOCOL.md section 4.1).
		PriorityLanguage: lang,
	}
	if namespace != DefaultNamespace {
		body.Namespace = namespace
	}
	if body.Languages == nil {
		body.Languages = []string{}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	url := c.apiURL + "/translate"
	c.debugf("POST %s %s", url, payload)
	res := c.tr.do(ctx, http.MethodPost, url, c.headers(""), payload)
	if !res.OK {
		return nil, errors.New(res.Error)
	}
	if res.Message != "" {
		c.logf("i18n-keyless: %s", res.Message)
	}
	var parsed translateResponse
	if err := json.Unmarshal(res.Body, &parsed); err != nil {
		return nil, err
	}
	byLang := make(map[string]string, len(parsed.Data.Translation.Languages))
	for lang, text := range parsed.Data.Translation.Languages {
		if text != nil && *text != "" {
			byLang[lang] = *text
		}
	}
	// Feed the store, otherwise every later call for this key POSTs again, forever.
	c.cachePostAnswer(namespace, storageKey, byLang)
	return byLang, nil
}

// headers is the exact application header set of every request (PROTOCOL.md section 3.2).
// A server sends no `unique_id`: the API counts it by its connection, which it cannot
// shape; any id this process invented would be wrong in one direction or the other.
func (c *Client) headers(etag string) map[string]string {
	h := map[string]string{
		"Content-Type":  "application/json",
		"Authorization": "Bearer " + c.cfg.APIKey,
		"Version":       Version,
		"sdk":           SDK,
	}
	if etag != "" {
		h["If-None-Match"] = etag
	}
	return h
}

// allLanguagesResponse is the `GET /translate/` answer: dictionaries keyed by language
// code then storage key.
type allLanguagesResponse struct {
	Data struct {
		Translations map[string]map[string]string `json:"translations"`
	} `json:"data"`
}

// refetch loads every language's dictionary of one namespace and merges it into the store.
// A failure is logged and changes nothing: the store keeps what it has.
func (c *Client) refetch(ctx context.Context, namespace string) {
	if c.cfg.GetAllTranslationsForAllLanguages != nil {
		byLang, err := c.cfg.GetAllTranslationsForAllLanguages(ctx)
		if err != nil {
			c.logf("i18n-keyless: fetch all translations error: %v", err)
			return
		}
		c.merge(byLang)
		return
	}
	res := c.fetchDictionary(ctx, "", namespace)
	if !res.OK {
		if res.Error != "" {
			c.logf("i18n-keyless: fetch all translations error: %s", res.Error)
		}
		return
	}
	if res.NotModified {
		return
	}
	var parsed allLanguagesResponse
	if err := json.Unmarshal(res.Body, &parsed); err != nil {
		c.logf("i18n-keyless: fetch all translations error: %v", err)
		return
	}
	c.merge(parsed.Data.Translations)
}

// merge adds dictionaries to the store: new values win, keys are never removed, languages
// the port does not know are dropped.
func (c *Client) merge(byLang map[string]map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for lang, dictionary := range byLang {
		if !IsLang(lang) {
			continue
		}
		for storageKey, text := range dictionary {
			c.translations[lang][storageKey] = text
		}
	}
}

// fetchDictionary performs a dictionary GET: `GET /translate/` (every language) when lang is
// "", `GET /translate/<lang>` otherwise, with the ETag of the previous answer replayed as
// If-None-Match. The cursor is never stored (it is global while fetches are per namespace),
// so the URL always carries an empty `last_refresh` when no ETag is known, like the node SDK.
// A 200 remembers the answer's ETag; a `message` is logged as a warning.
func (c *Client) fetchDictionary(ctx context.Context, lang, namespace string) result {
	if c.cfg.APIKey == "" && c.cfg.APIURL == "" {
		c.logf("i18n-keyless: No config found")
		return result{}
	}
	etagKey := EtagCacheKey(c.cfg.APIKey, lang, namespace)
	c.mu.Lock()
	etag := c.etags[etagKey]
	c.mu.Unlock()
	res := c.getDictionary(ctx, lang, namespace, etag)
	if res.OK && !res.NotModified && res.Etag != "" {
		c.mu.Lock()
		c.etags[etagKey] = res.Etag
		c.mu.Unlock()
	}
	return res
}

// getDictionary is the dictionary GET itself, with the given ETag replayed; the caller
// keeps the answer's ETag where it belongs (the client's map, or a namespace bucket).
func (c *Client) getDictionary(ctx context.Context, lang, namespace, etag string) result {
	empty := ""
	url := BuildDictionaryURL(c.apiURL, lang, &empty, namespace, etag)
	c.debugf("GET %s", url)
	res := c.tr.do(ctx, http.MethodGet, url, c.headers(etag), nil)
	if res.OK && !res.NotModified && res.Message != "" {
		c.logf("i18n-keyless: %s", res.Message)
	}
	return res
}

// recordUsage adds a storage key to the pending usage map with today's UTC date, once per
// key per day, and schedules the flush. Transient namespaces are never recorded.
func (c *Client) recordUsage(namespace, storageKey string, unpersisted bool) {
	if unpersisted || c.cfg.DisableUsage {
		return
	}
	today := c.now().UTC().Format("2006-01-02")
	c.mu.Lock()
	defer c.mu.Unlock()
	if today != c.usageDay {
		c.usageToday = map[string]struct{}{}
		c.usageDay = today
	}
	id := namespace + "\x00" + storageKey
	if _, seen := c.usageToday[id]; seen {
		return
	}
	c.usageToday[id] = struct{}{}
	bucket := c.usage[namespace]
	if bucket == nil {
		bucket = map[string]string{}
		c.usage[namespace] = bucket
	}
	bucket[storageKey] = today
	if c.usageTimer == nil {
		c.usageTimer = time.AfterFunc(c.usageDebounce, func() {
			c.mu.Lock()
			c.usageTimer = nil
			c.mu.Unlock()
			if err := c.FlushUsage(context.Background()); err != nil {
				c.logf("i18n-keyless: send translations usage error: %v", err)
			}
		})
	}
}

// usageRequest is the `POST /translate/last-used-translations` body.
type usageRequest struct {
	PrimaryLanguage              string                       `json:"primaryLanguage"`
	TranslationsUsageByNamespace map[string]map[string]string `json:"translationsUsageByNamespace"`
}

// FlushUsage sends the pending usage now instead of on the debounce: for a script that exits
// before the 10 s window. Only the delta travels: the keys recorded since the last successful
// flush. Nothing is sent when nothing is pending or without an API key. On failure (an
// error, or an `ok: false` answer) the entries go back to the pending map and travel with
// the next flush. The custom SendTranslationsUsage handler, when set, receives the default
// namespace's bucket only.
func (c *Client) FlushUsage(ctx context.Context) error {
	if c.cfg.APIKey == "" {
		c.logf("i18n-keyless: No config found")
		return nil
	}
	pending := c.takePendingUsage()
	if len(pending) == 0 {
		return nil
	}
	err := c.sendUsage(ctx, pending)
	if err != nil {
		c.restorePendingUsage(pending)
	}
	return err
}

func (c *Client) sendUsage(ctx context.Context, pending map[string]map[string]string) error {
	if c.cfg.SendTranslationsUsage != nil {
		bucket := pending[DefaultNamespace]
		if bucket == nil {
			bucket = map[string]string{}
		}
		return c.cfg.SendTranslationsUsage(ctx, bucket)
	}
	payload, err := json.Marshal(usageRequest{PrimaryLanguage: c.cfg.Languages.Primary, TranslationsUsageByNamespace: pending})
	if err != nil {
		return err
	}
	res := c.tr.do(ctx, http.MethodPost, c.apiURL+"/translate/last-used-translations", c.headers(""), payload)
	if !res.OK {
		return errors.New(res.Error)
	}
	if res.Message != "" {
		c.logf("i18n-keyless: %s", res.Message)
	}
	return nil
}

// takePendingUsage returns the pending usage map and leaves an empty one: a key recorded
// while the POST is in flight waits for the next flush.
func (c *Client) takePendingUsage() map[string]map[string]string {
	c.mu.Lock()
	defer c.mu.Unlock()
	pending := c.usage
	c.usage = map[string]map[string]string{}
	return pending
}

// restorePendingUsage puts the entries of a failed flush back, without overwriting a date
// recorded since (the newer date is the one to send).
func (c *Client) restorePendingUsage(failed map[string]map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for namespace, entries := range failed {
		bucket := c.usage[namespace]
		if bucket == nil {
			bucket = map[string]string{}
			c.usage[namespace] = bucket
		}
		for key, date := range entries {
			if current, ok := bucket[key]; !ok || current < date {
				bucket[key] = date
			}
		}
	}
}

func (c *Client) logf(format string, v ...any) {
	c.logger.Printf(format, v...)
}

func (c *Client) debugf(format string, v ...any) {
	if c.cfg.Debug {
		c.logger.Printf("i18n-keyless: "+format, v...)
	}
}

/*
 * Lazy namespaces.
 *
 * Init loads the default namespace only. Every other namespace (one per product, per user,
 * per discussion: thousands of them) would otherwise cost one awaited `POST /translate` per
 * string after every restart, and stay in memory forever.
 *
 * Each of them gets a bucket instead, loaded one language at a time: the first miss of
 * (namespace, lang) downloads that dictionary once (`GET /translate/<lang>?namespace=...`,
 * shared by concurrent callers) and later calls are served from memory. Only the languages
 * actually served are held. The buckets form an LRU bounded by Config.MaxNamespaces: the
 * least recently used one is dropped with its ETags, and downloaded again at its next miss.
 */

// DefaultMaxNamespaces is the default of Config.MaxNamespaces.
const DefaultMaxNamespaces = 1000

// namespaceBucket holds the dictionaries of one lazily loaded namespace.
type namespaceBucket struct {
	// loaded lists the languages whose dictionary was fetched, or whose fetch failed: a
	// failed load is never retried at a miss (the misses then POST one by one).
	loaded       map[string]bool
	translations map[string]map[string]string
	// etags is per language and lives in the bucket, so eviction drops it too.
	etags map[string]string
	elem  *list.Element
}

// nsLoad is one in-flight dictionary load, shared by every caller of the same
// (namespace, lang).
type nsLoad struct {
	done chan struct{}
}

// oneLanguageResponse is the `GET /translate/<lang>` answer: one dictionary keyed by
// storage key.
type oneLanguageResponse struct {
	Data struct {
		Translations map[string]string `json:"translations"`
	} `json:"data"`
}

// isBootNamespace reports whether namespace is the one Init loads into the flat store:
// never lazy, never evicted.
func (c *Client) isBootNamespace(namespace string) bool {
	return namespace == ResolveNamespace("", c.cfg.DefaultNamespace)
}

// lazyEnabled reports whether misses may load dictionaries: the official or a self-hosted
// API, with no custom handler.
func (c *Client) lazyEnabled() bool {
	return (c.cfg.APIKey != "" || c.cfg.APIURL != "") &&
		c.cfg.HandleTranslate == nil && c.cfg.GetAllTranslationsForAllLanguages == nil
}

// isLazyNamespace reports whether (namespace, lang) is served by a lazily loaded bucket:
// lazy loading enabled, not the default namespace, not covered by the bundle.
func (c *Client) isLazyNamespace(namespace, lang string) bool {
	return c.lazyEnabled() && !c.isBootNamespace(namespace) && !BundleCovers(c.bundle, namespace, lang)
}

// canLoadLazily reports whether a miss of (namespace, lang) loads its dictionary first.
func (c *Client) canLoadLazily(namespace, lang string) bool {
	if !c.isLazyNamespace(namespace, lang) {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.buckets[namespace]
	return b == nil || !b.loaded[lang]
}

func (c *Client) maxNamespaces() int {
	if c.cfg.MaxNamespaces < 1 {
		return DefaultMaxNamespaces
	}
	return c.cfg.MaxNamespaces
}

// touchBucketLocked returns the bucket of a namespace (creating it when asked) and marks it
// most recently used, dropping the least recently used ones past the bound. c.mu is held.
func (c *Client) touchBucketLocked(namespace string, create bool) *namespaceBucket {
	b := c.buckets[namespace]
	switch {
	case b != nil:
		c.lru.MoveToFront(b.elem)
		return b
	case !create:
		return nil
	}
	b = &namespaceBucket{loaded: map[string]bool{}, translations: map[string]map[string]string{}, etags: map[string]string{}}
	b.elem = c.lru.PushFront(namespace)
	c.buckets[namespace] = b
	for max := c.maxNamespaces(); c.lru.Len() > max; {
		oldest := c.lru.Back()
		c.lru.Remove(oldest)
		delete(c.buckets, oldest.Value.(string))
	}
	return b
}

// lookupStored is the stored translation of a key: the namespace bucket first, then the
// flat store (the default namespace, the bundle and the HandleTranslate answers).
func (c *Client) lookupStored(namespace, lang, storageKey string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.isBootNamespace(namespace) {
		if b := c.touchBucketLocked(namespace, false); b != nil {
			if text := b.translations[lang][storageKey]; text != "" {
				return text
			}
		}
	}
	return c.translations[lang][storageKey]
}

// cacheInBucket caches one translation in a namespace bucket.
func (c *Client) cacheInBucket(namespace, lang, storageKey, text string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.touchBucketLocked(namespace, true)
	if b.translations[lang] == nil {
		b.translations[lang] = map[string]string{}
	}
	b.translations[lang][storageKey] = text
}

// cachePostAnswer caches a `POST /translate` answer: into the flat store for the default
// namespace, otherwise into the namespace bucket for the languages it already loaded (the
// caller adds its own language, see Translate). Holding all 48 languages of every user
// generated string is what made a process grow.
func (c *Client) cachePostAnswer(namespace, storageKey string, byLang map[string]string) {
	if c.isBootNamespace(namespace) {
		c.cache(storageKey, byLang)
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.buckets[namespace]
	if b == nil {
		return
	}
	for lang := range b.loaded {
		if text := byLang[lang]; text != "" {
			if b.translations[lang] == nil {
				b.translations[lang] = map[string]string{}
			}
			b.translations[lang][storageKey] = text
		}
	}
}

// loadNamespaceLanguage downloads the dictionary of (namespace, lang) into its bucket and
// waits for it (or for ctx). Concurrent callers share one request, which runs off the
// caller's goroutine so a cancelled caller does not abandon the others. A failed load marks
// the language loaded anyway, so an API outage never turns every miss into a GET plus a POST.
func (c *Client) loadNamespaceLanguage(ctx context.Context, namespace, lang string) {
	id := namespace + "\x00" + lang
	c.mu.Lock()
	load, ok := c.nsLoads[id]
	if !ok {
		load = &nsLoad{done: make(chan struct{})}
		c.nsLoads[id] = load
		etag := ""
		if b := c.buckets[namespace]; b != nil {
			etag = b.etags[lang]
		}
		c.bg.Add(1)
		go func() {
			defer c.bg.Done()
			c.runNamespaceLoad(context.WithoutCancel(ctx), namespace, lang, etag)
			c.mu.Lock()
			delete(c.nsLoads, id)
			c.mu.Unlock()
			close(load.done)
		}()
	}
	c.mu.Unlock()
	select {
	case <-load.done:
	case <-ctx.Done():
	}
}

func (c *Client) runNamespaceLoad(ctx context.Context, namespace, lang, etag string) {
	res := c.getDictionary(ctx, lang, namespace, etag)
	var parsed oneLanguageResponse
	if res.OK && !res.NotModified {
		if err := json.Unmarshal(res.Body, &parsed); err != nil {
			res = result{Error: err.Error()}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.touchBucketLocked(namespace, true)
	b.loaded[lang] = true
	if res.NotModified {
		return
	}
	if !res.OK {
		c.logf("i18n-keyless: could not load namespace %q in %q: %s", namespace, lang, res.Error)
		return
	}
	if res.Etag != "" {
		b.etags[lang] = res.Etag
	}
	dictionary := b.translations[lang]
	if dictionary == nil {
		dictionary = map[string]string{}
		b.translations[lang] = dictionary
	}
	for storageKey, text := range parsed.Data.Translations {
		if text != "" {
			dictionary[storageKey] = text
		}
	}
}

// LoadNamespace loads a namespace into memory ahead of time, so its first calls answer
// without a request. It never fails: a failed load is logged, and the misses of that
// namespace POST as before.
//
//   - The default namespace (an empty namespace means it): every language is fetched again
//     (one `GET /translate/`) and merged into the store, which also refreshes a long running
//     process with the edits made on the dashboard.
//   - Any other namespace: one `GET /translate/<lang>?namespace=...` per language, in
//     parallel. A language already in memory is revalidated with its ETag (a 304 costs no
//     body and keeps the data), so this also refreshes a namespace. Pass the languages you
//     serve; none means every supported language except the primary one (whose text is the
//     key itself). A language the bundle covers, or with custom handlers, is not loaded.
func (c *Client) LoadNamespace(ctx context.Context, namespace string, languages ...string) {
	namespace = ResolveNamespace(namespace, c.cfg.DefaultNamespace)
	if c.isBootNamespace(namespace) {
		c.refetch(ctx, namespace)
		return
	}
	if !c.lazyEnabled() {
		c.debugf("LoadNamespace(%q) skipped: custom handlers or no API configured", namespace)
		return
	}
	if len(languages) == 0 {
		for _, lang := range c.cfg.Languages.Supported {
			if lang != c.cfg.Languages.Primary {
				languages = append(languages, lang)
			}
		}
	}
	var wg sync.WaitGroup
	seen := map[string]bool{}
	for _, lang := range languages {
		if seen[lang] || !IsLang(lang) || !c.isLazyNamespace(namespace, lang) {
			continue
		}
		seen[lang] = true
		wg.Add(1)
		go func(lang string) {
			defer wg.Done()
			c.loadNamespaceLanguage(ctx, namespace, lang)
		}(lang)
	}
	wg.Wait()
}
