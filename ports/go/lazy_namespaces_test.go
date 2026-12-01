package i18nkeyless

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// The behaviours of packages/node/__tests__/lazy-namespaces.test.ts: lazy namespace loads,
// the LRU bound, LoadNamespace, and the usage delta.

// routedTransport answers each request with route(method, url) and records it, so a test
// can answer the dictionary GETs and the translate POSTs independently.
type routedTransport struct {
	mu    sync.Mutex
	route func(method, url string) scriptedAnswer
	reqs  []recordedRequest
}

func newRouted(route func(method, url string) scriptedAnswer) *routedTransport {
	return &routedTransport{route: route}
}

func (r *routedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	answer := r.route(req.Method, req.URL.String())
	r.mu.Unlock()
	one := newScripted(answer)
	resp, err := one.RoundTrip(req)
	r.mu.Lock()
	r.reqs = append(r.reqs, one.requests()...)
	r.mu.Unlock()
	return resp, err
}

func (r *routedTransport) setRoute(route func(method, url string) scriptedAnswer) {
	r.mu.Lock()
	r.route = route
	r.mu.Unlock()
}

func (r *routedTransport) requests() []recordedRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]recordedRequest(nil), r.reqs...)
}

func (r *routedTransport) urls(method string) []string {
	var out []string
	for _, req := range r.requests() {
		if req.Method == method {
			out = append(out, req.URL)
		}
	}
	return out
}

// okDict is a `GET /translate/<lang>` answer.
func okDict(translations map[string]string, etag string) scriptedAnswer {
	headers := map[string]string{}
	if etag != "" {
		headers["ETag"] = etag
	}
	return scriptedAnswer{Status: 200, StatusText: "OK", Headers: headers, Body: map[string]any{
		"ok": true, "error": "", "message": "",
		"data": map[string]any{"translations": translations, "uniqueId": "srv_x", "lastRefresh": "1"},
	}}
}

// routes answers dictionary GETs with get and POSTs with post (both optional).
func routes(get func(url string) scriptedAnswer, post func(url string) scriptedAnswer) func(string, string) scriptedAnswer {
	return func(method, url string) scriptedAnswer {
		if method == http.MethodGet && get != nil {
			return get(url)
		}
		if method == http.MethodPost && post != nil {
			return post(url)
		}
		return scriptedAnswer{Status: 500, StatusText: "unexpected"}
	}
}

func dict(translations map[string]string) func(string) scriptedAnswer {
	return func(string) scriptedAnswer { return okDict(translations, "") }
}

func translated(byLang map[string]any) func(string) scriptedAnswer {
	return func(string) scriptedAnswer { return okTranslate(byLang) }
}

func newLazyClient(t *testing.T, cfg Config, route func(string, string) scriptedAnswer) (*Client, *routedTransport) {
	t.Helper()
	if cfg.APIKey == "" {
		cfg.APIKey = "k"
	}
	rt := newRouted(route)
	c, _, _ := newTestClient(t, cfg, newScripted())
	c.tr.client = &http.Client{Transport: rt}
	return c, rt
}

const product1EnURL = "https://api.i18n-keyless.com/translate/en?last_refresh=&namespace=product-1"
const product1EsURL = "https://api.i18n-keyless.com/translate/es?last_refresh=&namespace=product-1"

func TestLazyLoadsOnceAndPostsNothingForAKeyItHolds(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(map[string]string{"Chaussure": "Shoe", "Taille": "Size"}), nil))
	ctx := context.Background()
	if got := c.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" {
		t.Errorf("first: %q", got)
	}
	if got := c.T(ctx, "Taille", "en", WithNamespace("product-1")); got != "Size" {
		t.Errorf("second: %q", got)
	}
	c.bg.Wait()
	if gets := rt.urls("GET"); len(gets) != 1 || gets[0] != product1EnURL {
		t.Errorf("GETs %v", gets)
	}
	if posts := rt.urls("POST"); len(posts) != 0 {
		t.Errorf("POSTs %v", posts)
	}
}

func TestLazyConcurrentCallersShareOneGet(t *testing.T) {
	release := make(chan struct{})
	c, rt := newLazyClient(t, Config{}, routes(func(string) scriptedAnswer {
		a := okDict(map[string]string{"Chaussure": "Shoe"}, "")
		a.Block = release
		return a
	}, nil))
	var wg sync.WaitGroup
	results := make([]string, 20)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i] = c.T(context.Background(), "Chaussure", "en", WithNamespace("product-1"))
		}(i)
	}
	time.Sleep(20 * time.Millisecond)
	close(release)
	wg.Wait()
	c.bg.Wait()
	for _, r := range results {
		if r != "Shoe" {
			t.Errorf("a caller got %q", r)
		}
	}
	if len(rt.urls("GET")) != 1 || len(rt.urls("POST")) != 0 {
		t.Errorf("GETs %v, POSTs %v", rt.urls("GET"), rt.urls("POST"))
	}
}

func TestLazyLoadsEachLanguageOnItsOwn(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(func(url string) scriptedAnswer {
		if strings.Contains(url, "/translate/es") {
			return okDict(map[string]string{"Chaussure": "Zapato"}, "")
		}
		return okDict(map[string]string{"Chaussure": "Shoe"}, "")
	}, nil))
	ctx := context.Background()
	if got := c.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" {
		t.Errorf("en: %q", got)
	}
	if got := c.T(ctx, "Chaussure", "es", WithNamespace("product-1")); got != "Zapato" {
		t.Errorf("es: %q", got)
	}
	if gets := rt.urls("GET"); len(gets) != 2 || gets[0] != product1EnURL || gets[1] != product1EsURL {
		t.Errorf("GETs %v", gets)
	}
}

func TestLazyPostsAKeyTheDictionaryLacksOnceAndCachesItInTheNamespace(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(map[string]string{}), translated(map[string]any{"fr": "Nouveau", "en": "New", "es": "Nuevo"})))
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if got := c.T(ctx, "Nouveau", "en", WithNamespace("product-1")); got != "New" {
			t.Errorf("call %d: %q", i, got)
		}
	}
	c.bg.Wait()
	// One GET, one POST, and no refetch after the burst: the bucket already holds it.
	if len(rt.urls("GET")) != 1 || len(rt.urls("POST")) != 1 {
		t.Errorf("GETs %v, POSTs %v", rt.urls("GET"), rt.urls("POST"))
	}
	// The flat store and the other namespaces never see it.
	if c.lookup("en", "Nouveau") != "" {
		t.Error("a lazy namespace's POST answer reached the flat store")
	}
	rt.setRoute(routes(dict(map[string]string{}), translated(map[string]any{"en": "New (other)"})))
	if got := c.T(ctx, "Nouveau", "en", WithNamespace("product-2")); got != "New (other)" {
		t.Errorf("other namespace: %q", got)
	}
}

func TestLazyKeepsOnlyTheServedLanguagesFromAPostAnswer(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(map[string]string{}), translated(map[string]any{"en": "New", "es": "Nuevo"})))
	ctx := context.Background()
	c.T(ctx, "Nouveau", "en", WithNamespace("product-1"))
	c.mu.Lock()
	held := len(c.buckets["product-1"].translations["es"])
	c.mu.Unlock()
	if held != 0 {
		t.Error("es was cached from the POST although the bucket does not serve it")
	}
	// es is loaded at its first call, not taken from the POST.
	rt.setRoute(routes(dict(map[string]string{"Nouveau": "Nuevo (dictionary)"}), nil))
	if got := c.T(ctx, "Nouveau", "es", WithNamespace("product-1")); got != "Nuevo (dictionary)" {
		t.Errorf("es: %q", got)
	}
	if len(rt.urls("POST")) != 1 {
		t.Errorf("POSTs %v", rt.urls("POST"))
	}
}

func TestLazyFindsAUGCKeyByItsRawText(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(map[string]string{"Hola mundo": "Hello world"}), nil))
	got := c.T(context.Background(), "Hola mundo", "en", WithNamespace("ugc-provider-7"), WithOriginLanguage("es"), WithUnpersistedNamespace())
	if got != "Hello world" || len(rt.urls("POST")) != 0 {
		t.Errorf("%q, POSTs %v", got, rt.urls("POST"))
	}
}

func TestLazyFailedLoadFallsBackToPostAndIsNotRetried(t *testing.T) {
	notOK := scriptedAnswer{Status: 200, StatusText: "OK", Body: map[string]any{"ok": false, "error": "HTTP 500"}}
	c, rt := newLazyClient(t, Config{}, routes(func(string) scriptedAnswer { return notOK }, translated(map[string]any{"en": "Shoe"})))
	ctx := context.Background()
	if got := c.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" {
		t.Errorf("first: %q", got)
	}
	rt.setRoute(routes(func(string) scriptedAnswer { return notOK }, translated(map[string]any{"en": "Size"})))
	if got := c.T(ctx, "Taille", "en", WithNamespace("product-1")); got != "Size" {
		t.Errorf("second: %q", got)
	}
	c.bg.Wait()
	if len(rt.urls("GET")) != 1 || len(rt.urls("POST")) != 2 {
		t.Errorf("GETs %v, POSTs %v", rt.urls("GET"), rt.urls("POST"))
	}

	// A load that fails on the network (retried by the transport) still ends in the POST.
	down, _ := newLazyClient(t, Config{}, routes(func(string) scriptedAnswer { return scriptedAnswer{NetworkError: "boom"} }, translated(map[string]any{"en": "Shoe"})))
	if got := down.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" {
		t.Errorf("network failure: %q", got)
	}
}

func TestLazyNeverLoadsTheDefaultNamespaceThePrimaryLanguageOrWithHandlers(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(nil), translated(map[string]any{"en": "Hi"})))
	c.seed("en", map[string]string{"Bonjour": "Hello"})
	ctx := context.Background()
	if got := c.T(ctx, "Bonjour", "en"); got != "Hello" {
		t.Errorf("hit: %q", got)
	}
	if got := c.T(ctx, "Salut", "en"); got != "Hi" {
		t.Errorf("default namespace miss: %q", got)
	}
	if got := c.T(ctx, "Chaussure", "fr", WithNamespace("product-1")); got != "Chaussure" {
		t.Errorf("primary: %q", got)
	}
	c.bg.Wait()
	// The only GET is the refetch that follows the default namespace's burst.
	if gets := rt.urls("GET"); len(gets) != 1 || !strings.HasSuffix(gets[0], "/translate/?last_refresh=") {
		t.Errorf("GETs %v", gets)
	}

	// forceTemporary always POSTs, without a load.
	if got := c.T(ctx, "Chaussure", "en", WithNamespace("product-1"), WithForceTemporary(map[string]string{"en": "Hi"})); got != "Hi" {
		t.Errorf("forceTemporary: %q", got)
	}
	if gets := rt.urls("GET"); len(gets) != 1 {
		t.Errorf("forceTemporary loaded: %v", gets)
	}

	custom, crt := newLazyClient(t, Config{HandleTranslate: func(context.Context, string) (map[string]string, error) {
		return map[string]string{"en": "Shoe"}, nil
	}}, routes(nil, nil))
	if got := custom.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" || len(crt.requests()) != 0 {
		t.Errorf("custom handler: %q, %d requests", got, len(crt.requests()))
	}
	custom.LoadNamespace(ctx, "product-1")
	if len(crt.requests()) != 0 {
		t.Error("LoadNamespace loaded with custom handlers")
	}
}

func TestLazyTreatsTheConfiguredDefaultNamespaceAsTheBootOne(t *testing.T) {
	c, rt := newLazyClient(t, Config{DefaultNamespace: "server"}, routes(dict(nil), nil))
	c.seed("en", map[string]string{"Bonjour": "Hello"})
	if got := c.T(context.Background(), "Bonjour", "en", WithNamespace("server")); got != "Hello" || len(rt.requests()) != 0 {
		t.Errorf("%q, %d requests", got, len(rt.requests()))
	}
}

func TestLazyDoesNotLoadWhatTheBundleCovers(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(dict(nil), translated(nil)))
	c.bundle = &BundleManifest{PrimaryLanguage: "fr", Namespaces: map[string]BundleNamespace{"product-1": {LastRefresh: "1", Languages: []string{"en"}}}}
	c.seed("en", map[string]string{"Chaussure": "Shoe"})
	if got := c.T(context.Background(), "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" || len(rt.urls("GET")) != 0 {
		t.Errorf("%q, GETs %v", got, rt.urls("GET"))
	}
	if c.canLoadLazily("product-1", "en") || !c.canLoadLazily("product-1", "es") {
		t.Error("bundle coverage is per language")
	}
}

func TestLazyEvictsTheLeastRecentlyUsedNamespace(t *testing.T) {
	c, rt := newLazyClient(t, Config{MaxNamespaces: 2}, routes(func(url string) scriptedAnswer {
		return okDict(map[string]string{"Chaussure": "Shoe " + url[strings.Index(url, "namespace=")+len("namespace="):]}, "")
	}, nil))
	tr := func(namespace string) string {
		return c.T(context.Background(), "Chaussure", "en", WithNamespace(namespace))
	}
	tr("product-1")
	tr("product-2")
	tr("product-1") // product-1 becomes the most recent, product-2 the oldest
	tr("product-3") // evicts product-2
	if n := len(rt.urls("GET")); n != 3 {
		t.Errorf("%d GETs, want 3", n)
	}
	if got := tr("product-1"); got != "Shoe product-1" || len(rt.urls("GET")) != 3 {
		t.Errorf("product-1: %q, %d GETs", got, len(rt.urls("GET")))
	}
	if got := tr("product-2"); got != "Shoe product-2" || len(rt.urls("GET")) != 4 {
		t.Errorf("product-2: %q, %d GETs", got, len(rt.urls("GET")))
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.buckets) != 2 || c.lru.Len() != 2 {
		t.Errorf("%d buckets, %d in the LRU", len(c.buckets), c.lru.Len())
	}
}

func TestLoadNamespaceLoadsEverySupportedLanguageButThePrimary(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(func(url string) scriptedAnswer {
		if strings.Contains(url, "/translate/es") {
			return okDict(map[string]string{"Chaussure": "Zapato"}, "")
		}
		return okDict(map[string]string{"Chaussure": "Shoe"}, "")
	}, nil))
	ctx := context.Background()
	c.LoadNamespace(ctx, "product-1")
	gets := rt.urls("GET")
	sort.Strings(gets)
	if len(gets) != 2 || gets[0] != product1EnURL || gets[1] != product1EsURL {
		t.Errorf("GETs %v", gets)
	}
	if got := c.T(ctx, "Chaussure", "es", WithNamespace("product-1")); got != "Zapato" || len(rt.requests()) != 2 {
		t.Errorf("%q, %d requests", got, len(rt.requests()))
	}
}

func TestLoadNamespaceRevalidatesALoadedLanguageWithItsEtag(t *testing.T) {
	answers := []scriptedAnswer{okDict(map[string]string{"Chaussure": "Shoe"}, `W/"1"`), {Status: 304, StatusText: "Not Modified"}}
	n := 0
	c, rt := newLazyClient(t, Config{}, routes(func(string) scriptedAnswer { n++; return answers[n-1] }, nil))
	ctx := context.Background()
	c.LoadNamespace(ctx, "product-1", "en")
	c.LoadNamespace(ctx, "product-1", "en")
	reqs := rt.requests()
	if len(reqs) != 2 || reqs[1].URL != "https://api.i18n-keyless.com/translate/en?namespace=product-1" || reqs[1].Headers["If-None-Match"] != `W/"1"` {
		t.Fatalf("requests %+v", reqs)
	}
	if got := c.T(ctx, "Chaussure", "en", WithNamespace("product-1")); got != "Shoe" || len(rt.requests()) != 2 {
		t.Errorf("after a 304: %q", got)
	}
}

func TestLoadNamespaceRefreshesTheDefaultNamespaceIntoTheFlatStore(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(func(string) scriptedAnswer {
		return okAll(map[string]map[string]string{"en": {"Bonjour": "Hi there"}}, "")
	}, nil))
	c.seed("en", map[string]string{"Bonjour": "Hello"})
	c.LoadNamespace(context.Background(), "")
	if got := c.T(context.Background(), "Bonjour", "en"); got != "Hi there" {
		t.Errorf("%q", got)
	}
	if gets := rt.urls("GET"); len(gets) != 1 || !strings.HasSuffix(gets[0], "/translate/?last_refresh=") {
		t.Errorf("GETs %v", gets)
	}
}

func TestLazyPrimaryEnTargetFr(t *testing.T) {
	c, rt := newLazyClient(t, Config{Languages: Languages{Primary: "en", Supported: []string{"en", "fr"}}},
		routes(dict(map[string]string{"Shoe": "Chaussure"}), translated(map[string]any{"en": "Size", "fr": "Taille"})))
	ctx := context.Background()
	if got := c.T(ctx, "Shoe", "en", WithNamespace("product-1")); got != "Shoe" || len(rt.requests()) != 0 {
		t.Errorf("primary en: %q, %d requests", got, len(rt.requests()))
	}
	if got := c.T(ctx, "Shoe", "fr", WithNamespace("product-1")); got != "Chaussure" {
		t.Errorf("fr: %q", got)
	}
	if got := c.T(ctx, "Size", "fr", WithNamespace("product-1")); got != "Taille" {
		t.Errorf("fr miss: %q", got)
	}
	gets := rt.urls("GET")
	if len(gets) != 1 || gets[0] != "https://api.i18n-keyless.com/translate/fr?last_refresh=&namespace=product-1" {
		t.Errorf("GETs %v", gets)
	}
	c.LoadNamespace(ctx, "product-1") // default languages: supported minus en
	for _, u := range rt.urls("GET") {
		if strings.Contains(u, "/translate/en") {
			t.Errorf("the primary language was loaded: %s", u)
		}
	}
}

func usageBodies(rt *routedTransport) []map[string]any {
	var out []map[string]any
	for _, r := range rt.requests() {
		if strings.HasSuffix(r.URL, "/last-used-translations") {
			out = append(out, r.Body["translationsUsageByNamespace"].(map[string]any))
		}
	}
	return out
}

func usageOK(string) scriptedAnswer {
	return scriptedAnswer{Status: 200, StatusText: "OK", Body: map[string]any{"ok": true}}
}

func TestUsageSendsOnlyTheDelta(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(nil, usageOK))
	ctx := context.Background()
	c.T(ctx, "Bonjour", "fr")
	_ = c.FlushUsage(ctx)
	c.T(ctx, "Bonjour", "fr") // same day: not recorded again
	c.T(ctx, "Merci", "fr")
	_ = c.FlushUsage(ctx)
	_ = c.FlushUsage(ctx) // nothing new: no POST
	bodies := usageBodies(rt)
	if len(bodies) != 2 || !jsonEqual(bodies[0], map[string]any{"default": map[string]any{"Bonjour": "2026-08-04"}}) ||
		!jsonEqual(bodies[1], map[string]any{"default": map[string]any{"Merci": "2026-08-04"}}) {
		t.Errorf("usage bodies %v", bodies)
	}
}

func TestUsageOfAFailedFlushTravelsWithTheNextOne(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(nil, func(string) scriptedAnswer {
		return scriptedAnswer{Status: 200, StatusText: "OK", Body: map[string]any{"ok": false, "error": "HTTP 500"}}
	}))
	ctx := context.Background()
	c.T(ctx, "Bonjour", "fr")
	if err := c.FlushUsage(ctx); err == nil {
		t.Error("an ok:false answer must be an error")
	}
	rt.setRoute(routes(nil, usageOK))
	c.T(ctx, "Merci", "fr")
	if err := c.FlushUsage(ctx); err != nil {
		t.Fatal(err)
	}
	bodies := usageBodies(rt)
	if len(bodies) != 2 || !jsonEqual(bodies[1], map[string]any{"default": map[string]any{"Bonjour": "2026-08-04", "Merci": "2026-08-04"}}) {
		t.Errorf("usage bodies %v", bodies)
	}

	// A restored entry never overwrites a newer date recorded meanwhile.
	c.mu.Lock()
	c.usage = map[string]map[string]string{"default": {"Bonjour": "2026-08-05"}}
	c.mu.Unlock()
	c.restorePendingUsage(map[string]map[string]string{"default": {"Bonjour": "2026-08-04", "Merci": "2026-08-04"}})
	if c.usage["default"]["Bonjour"] != "2026-08-05" || c.usage["default"]["Merci"] != "2026-08-04" {
		t.Errorf("restored %v", c.usage)
	}

	// A failing custom handler restores the entries too.
	h, _ := newLazyClient(t, Config{SendTranslationsUsage: func(context.Context, map[string]string) error { return errors.New("down") }}, routes(nil, nil))
	h.T(ctx, "Bonjour", "fr")
	if err := h.FlushUsage(ctx); err == nil || h.usage["default"]["Bonjour"] == "" {
		t.Errorf("handler failure: %v, pending %v", err, h.usage)
	}
}

func TestUsageRecordsAKeyAgainTheNextUTCDay(t *testing.T) {
	c, rt := newLazyClient(t, Config{}, routes(nil, usageOK))
	ctx := context.Background()
	now := time.Date(2026, 12, 1, 23, 59, 0, 0, time.UTC)
	c.now = func() time.Time { return now }
	c.T(ctx, "Bonjour", "fr")
	_ = c.FlushUsage(ctx)
	now = time.Date(2026, 12, 2, 0, 1, 0, 0, time.UTC)
	c.T(ctx, "Bonjour", "fr")
	_ = c.FlushUsage(ctx)
	bodies := usageBodies(rt)
	if len(bodies) != 2 || !jsonEqual(bodies[1], map[string]any{"default": map[string]any{"Bonjour": "2026-12-02"}}) {
		t.Errorf("usage bodies %v", bodies)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.usageToday) != 1 || c.usageDay != "2026-12-02" {
		t.Errorf("the set of the day was not reset: %v %s", c.usageToday, c.usageDay)
	}
}
