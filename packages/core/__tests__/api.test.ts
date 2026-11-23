import { describe, it, expect, vi, beforeEach } from "vitest";
import { api } from "../api.ts";

const methods = [
  "fetchTranslation",
  "fetchTranslationsForOneLanguage",
  "fetchAllTranslationsForAllLanguages",
  "postLastUsedTranslations",
] as const;

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("api", () => {
  it.each(methods)("%s parses the body on a 200", async (method) => {
    global.fetch = vi.fn().mockResolvedValue({ status: 200, json: async () => ({ ok: true }) }) as never;
    await expect(api[method]("https://x.test", {})).resolves.toEqual({ ok: true });
  });

  it.each(methods)("%s reports the status text on a non-200, without throwing", async (method) => {
    global.fetch = vi
      .fn()
      .mockResolvedValue({ status: 500, statusText: "Internal Server Error", json: async () => ({}) }) as never;
    await expect(api[method]("https://x.test", {})).resolves.toEqual({
      ok: false,
      error: "Internal Server Error",
    });
  });

  it.each(methods)("%s reports the reason from a 4xx JSON body, not the status text", async (method) => {
    global.fetch = vi.fn().mockResolvedValue({
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ ok: false, error: "Translation context is too long", message: "" }),
    }) as never;
    await expect(api[method]("https://x.test", {})).resolves.toEqual({
      ok: false,
      error: "Translation context is too long",
    });
  });

  it.each(methods)("%s falls back to the status text when a 4xx body has no reason", async (method) => {
    global.fetch = vi.fn().mockResolvedValue({
      status: 400,
      statusText: "Bad Request",
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    }) as never;
    await expect(api[method]("https://x.test", {})).resolves.toEqual({ ok: false, error: "Bad Request" });
  });

  it.each(methods)("%s turns a network failure into an ok:false result", async (method) => {
    global.fetch = vi.fn().mockRejectedValue(new Error("offline")) as never;
    await expect(api[method]("https://x.test", {})).resolves.toEqual({ ok: false, error: "offline" });
  });

  it("passes the url and init through to fetch, adding only the timeout signal", async () => {
    const spy = vi.fn().mockResolvedValue({ status: 200, json: async () => ({}) });
    global.fetch = spy as never;
    const init = { method: "POST", headers: { Authorization: "Bearer k" } };

    await api.fetchTranslation("https://x.test/translate", init);

    const [url, sentInit] = spy.mock.calls[0];
    expect(url).toBe("https://x.test/translate");
    // Everything the caller passed survives verbatim...
    expect(sentInit).toMatchObject(init);
    // ...and `signal` is the one field fetchWithRetry owns: it is what aborts at 10s.
    expect(sentInit.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(sentInit).sort()).toEqual(["headers", "method", "signal"]);
  });
});
