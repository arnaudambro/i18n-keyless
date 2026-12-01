import { describe, it, expect, vi, beforeEach } from "vitest";

const okAll = (translations: Record<string, Record<string, string>> = {}) => ({
  ok: true,
  data: { translations, uniqueId: "u1", lastRefresh: "1" },
  error: "",
  message: "",
});
const okDict = (translations: Record<string, string>, etag?: string) => ({
  ok: true,
  data: { translations, uniqueId: "u1", lastRefresh: "1" },
  error: "",
  message: "",
  ...(etag ? { etag } : {}),
});
const okOne = (translation: Record<string, string>) => ({ ok: true, data: { translation }, error: "", message: "" });
const headersOf = (call: unknown[]) => (call[1] as RequestInit).headers as Record<string, string>;

/** Fresh module registry per test: the buckets live at module level in the service. */
async function load(extra: Record<string, unknown> = {}) {
  vi.resetModules();
  const core = await import("i18n-keyless-core");
  const service = await import("../service.ts");
  vi.spyOn(core.api, "fetchAllTranslationsForAllLanguages").mockResolvedValue(okAll({ en: { Bonjour: "Hello" } }) as never);
  await service.init({
    languages: { primary: "fr", supported: ["fr", "en", "es"] },
    API_KEY: "k",
    ...extra,
  } as never);
  const get = vi.spyOn(core.api, "fetchTranslationsForOneLanguage");
  const post = vi.spyOn(core.api, "fetchTranslation");
  return { service, api: core.api, get, post };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("lazy namespace loading", () => {
  it("loads the dictionary of (namespace, language) once and POSTs nothing for a key it holds", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue(okDict({ Chaussure: "Shoe", Taille: "Size" }) as never);

    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
    await expect(service.awaitForTranslationOrThrow("Taille", "en", { namespace: "product-1" })).resolves.toBe("Size");

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe("https://api.i18n-keyless.com/translate/en?last_refresh=&namespace=product-1");
    expect(post).not.toHaveBeenCalled();
  });

  it("shares one GET between concurrent first calls", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue(okDict({ Chaussure: "Shoe" }) as never);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" }))
    );

    expect(results).toEqual(Array(20).fill("Shoe"));
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("loads each language on its own, and only the languages served", async () => {
    const { service, get } = await load();
    get.mockImplementation(async (url: string) =>
      okDict(url.includes("/translate/es") ? { Chaussure: "Zapato" } : { Chaussure: "Shoe" }) as never
    );

    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
    await expect(service.awaitForTranslationOrThrow("Chaussure", "es", { namespace: "product-1" })).resolves.toBe("Zapato");

    expect(get.mock.calls.map((call) => call[0])).toEqual([
      "https://api.i18n-keyless.com/translate/en?last_refresh=&namespace=product-1",
      "https://api.i18n-keyless.com/translate/es?last_refresh=&namespace=product-1",
    ]);
  });

  it("POSTs a key the loaded dictionary lacks, once, and caches the answer in the namespace", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue(okDict({}) as never);
    post.mockResolvedValue(okOne({ fr: "Nouveau", en: "New", es: "Nuevo" }) as never);

    await expect(service.awaitForTranslationOrThrow("Nouveau", "en", { namespace: "product-1" })).resolves.toBe("New");
    await expect(service.awaitForTranslationOrThrow("Nouveau", "en", { namespace: "product-1" })).resolves.toBe("New");

    expect(get).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    // The other namespaces never see it: the flat store is untouched.
    get.mockResolvedValue(okDict({}) as never);
    post.mockResolvedValue(okOne({ en: "New (other)" }) as never);
    await expect(service.awaitForTranslationOrThrow("Nouveau", "en", { namespace: "product-2" })).resolves.toBe("New (other)");
  });

  it("keeps only the languages the bucket serves from a POST answer", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue(okDict({}) as never);
    post.mockResolvedValue(okOne({ en: "New", es: "Nuevo" }) as never);

    await service.awaitForTranslationOrThrow("Nouveau", "en", { namespace: "product-1" });
    // "es" was not served yet: its dictionary is loaded at its first call, not taken from the POST.
    get.mockResolvedValue(okDict({ Nouveau: "Nuevo (dictionary)" }) as never);
    await expect(service.awaitForTranslationOrThrow("Nouveau", "es", { namespace: "product-1" })).resolves.toBe(
      "Nuevo (dictionary)"
    );
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("finds a UGC key by its raw text in the loaded dictionary", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue(okDict({ "Hola mundo": "Hello world" }) as never);

    await expect(
      service.awaitForTranslationOrFallbackToOriginal("Hola mundo", "en", {
        namespace: "ugc-provider-7",
        originLanguage: "es",
        unpersistedNamespace: true,
      })
    ).resolves.toBe("Hello world");
    expect(post).not.toHaveBeenCalled();
  });

  it("falls back to the POST when the load fails, and does not retry the load at every miss", async () => {
    const { service, get, post } = await load();
    get.mockResolvedValue({ ok: false, error: "HTTP 500" } as never);
    post.mockResolvedValue(okOne({ en: "Shoe" }) as never);

    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
    post.mockResolvedValue(okOne({ en: "Size" }) as never);
    await expect(service.awaitForTranslationOrThrow("Taille", "en", { namespace: "product-1" })).resolves.toBe("Size");

    expect(get).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("survives a load that throws", async () => {
    const { service, get, post } = await load();
    get.mockRejectedValue(new Error("boom") as never);
    post.mockResolvedValue(okOne({ en: "Shoe" }) as never);

    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
  });

  it("never loads lazily the default namespace, the primary language, or with custom handlers", async () => {
    const { service, get, post } = await load();
    post.mockResolvedValue(okOne({ en: "Hi" }) as never);

    await expect(service.awaitForTranslationOrThrow("Bonjour", "en")).resolves.toBe("Hello");
    await expect(service.awaitForTranslationOrThrow("Salut", "en")).resolves.toBe("Hi");
    await expect(service.awaitForTranslationOrThrow("Chaussure", "fr", { namespace: "product-1" })).resolves.toBe("Chaussure");
    expect(get).not.toHaveBeenCalled();

    const custom = await load({ handleTranslate: vi.fn().mockResolvedValue(okOne({ en: "Shoe" })) });
    await expect(custom.service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
    expect(custom.get).not.toHaveBeenCalled();
  });

  it("treats a configured defaultNamespace as the boot namespace", async () => {
    const { service, get } = await load({ defaultNamespace: "server" });
    await expect(service.awaitForTranslationOrThrow("Bonjour", "en", { namespace: "server" })).resolves.toBe("Hello");
    expect(get).not.toHaveBeenCalled();
  });

  it("does not load a (namespace, language) the precompiled bundle covers", async () => {
    vi.resetModules();
    const core = await import("i18n-keyless-core");
    const service = await import("../service.ts");
    const get = vi.spyOn(core.api, "fetchTranslationsForOneLanguage");
    vi.spyOn(core.api, "fetchAllTranslationsForAllLanguages").mockResolvedValue(okAll() as never);
    await service.init({
      languages: { primary: "fr", supported: ["fr", "en"] },
      API_KEY: "k",
      bundle: {
        manifest: {
          primaryLanguage: "fr",
          languages: ["en", "fr"],
          exportedAt: "1",
          namespaces: { "product-1": { lastRefresh: "1", languages: ["en"] } },
        },
        load: async () => ({ Chaussure: "Shoe" }),
      },
    } as never);

    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
    expect(get).not.toHaveBeenCalled();
  });

  it("drops the least recently used namespace past maxNamespaces, and reloads it at its next miss", async () => {
    const { service, get } = await load({ maxNamespaces: 2 });
    get.mockImplementation(async (url: string) => okDict({ Chaussure: `Shoe ${url.split("namespace=")[1]}` }) as never);
    const t = (namespace: string) => service.awaitForTranslationOrThrow("Chaussure", "en", { namespace });

    await t("product-1");
    await t("product-2");
    await t("product-1"); // product-1 becomes the most recent, product-2 the oldest
    await t("product-3"); // evicts product-2
    expect(get).toHaveBeenCalledTimes(3);

    await expect(t("product-1")).resolves.toBe("Shoe product-1");
    expect(get).toHaveBeenCalledTimes(3);
    await expect(t("product-2")).resolves.toBe("Shoe product-2");
    expect(get).toHaveBeenCalledTimes(4);
  });
});

describe("loadNamespace", () => {
  it("loads every supported language but the primary one, then serves without requests", async () => {
    const { service, get, post } = await load();
    get.mockImplementation(async (url: string) =>
      okDict(url.includes("/translate/es") ? { Chaussure: "Zapato" } : { Chaussure: "Shoe" }) as never
    );

    await service.loadNamespace("product-1");
    expect(get.mock.calls.map((call) => call[0]).sort()).toEqual([
      "https://api.i18n-keyless.com/translate/en?last_refresh=&namespace=product-1",
      "https://api.i18n-keyless.com/translate/es?last_refresh=&namespace=product-1",
    ]);

    await expect(service.awaitForTranslationOrThrow("Chaussure", "es", { namespace: "product-1" })).resolves.toBe("Zapato");
    expect(get).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalled();
  });

  it("loads only the languages asked, and revalidates a loaded one with its ETag", async () => {
    const { service, get } = await load();
    get
      .mockResolvedValueOnce(okDict({ Chaussure: "Shoe" }, 'W/"1"') as never)
      .mockResolvedValueOnce({ ok: true, notModified: true } as never);

    await service.loadNamespace("product-1", ["en"]);
    await service.loadNamespace("product-1", ["en"]);

    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][0]).toBe("https://api.i18n-keyless.com/translate/en?namespace=product-1");
    expect(headersOf(get.mock.calls[1])["If-None-Match"]).toBe('W/"1"');
    await expect(service.awaitForTranslationOrThrow("Chaussure", "en", { namespace: "product-1" })).resolves.toBe("Shoe");
  });

  it("refreshes the default namespace into the flat store", async () => {
    const { service, api } = await load();
    vi.spyOn(api, "fetchAllTranslationsForAllLanguages").mockResolvedValue(okAll({ en: { Bonjour: "Hi there" } }) as never);

    await service.loadNamespace("default");

    await expect(service.awaitForTranslationOrThrow("Bonjour", "en")).resolves.toBe("Hi there");
  });

  it("does nothing before init", async () => {
    vi.resetModules();
    const core = await import("i18n-keyless-core");
    const service = await import("../service.ts");
    const get = vi.spyOn(core.api, "fetchTranslationsForOneLanguage");
    await service.loadNamespace("product-1");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("usage: only the delta travels", () => {
  const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

  it("sends each key once, then only the keys recorded since", async () => {
    const { service, api } = await load();
    const usage = vi.spyOn(api, "postLastUsedTranslations").mockResolvedValue({ ok: true, message: "" } as never);

    await service.awaitForTranslationOrThrow("Bonjour", "fr");
    await service.sendTranslationsUsageToI18nKeyless();
    await service.awaitForTranslationOrThrow("Bonjour", "fr"); // same day: not recorded again
    await service.awaitForTranslationOrThrow("Merci", "fr");
    await service.sendTranslationsUsageToI18nKeyless();
    await service.sendTranslationsUsageToI18nKeyless(); // nothing new: no POST

    expect(usage).toHaveBeenCalledTimes(2);
    expect(Object.keys(bodyOf(usage.mock.calls[0]).translationsUsageByNamespace.default)).toEqual(["Bonjour"]);
    expect(Object.keys(bodyOf(usage.mock.calls[1]).translationsUsageByNamespace.default)).toEqual(["Merci"]);
  });

  it("sends the entries of a failed POST again with the next one", async () => {
    const { service, api } = await load();
    const usage = vi
      .spyOn(api, "postLastUsedTranslations")
      .mockResolvedValueOnce({ ok: false, error: "HTTP 500" } as never)
      .mockResolvedValue({ ok: true, message: "" } as never);

    await service.awaitForTranslationOrThrow("Bonjour", "fr");
    await service.sendTranslationsUsageToI18nKeyless();
    await service.awaitForTranslationOrThrow("Merci", "fr");
    await service.sendTranslationsUsageToI18nKeyless();

    expect(Object.keys(bodyOf(usage.mock.calls[1]).translationsUsageByNamespace.default).sort()).toEqual(["Bonjour", "Merci"]);
  });

  it("records a key again the next UTC day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-01T23:59:00Z"));
      const { service, api } = await load();
      const usage = vi.spyOn(api, "postLastUsedTranslations").mockResolvedValue({ ok: true, message: "" } as never);

      await service.awaitForTranslationOrThrow("Bonjour", "fr");
      await service.sendTranslationsUsageToI18nKeyless();
      vi.setSystemTime(new Date("2026-12-02T00:01:00Z"));
      await service.awaitForTranslationOrThrow("Bonjour", "fr");
      await service.sendTranslationsUsageToI18nKeyless();

      expect(bodyOf(usage.mock.calls[1]).translationsUsageByNamespace.default).toEqual({ Bonjour: "2026-12-02" });
    } finally {
      vi.useRealTimers();
    }
  });
});
