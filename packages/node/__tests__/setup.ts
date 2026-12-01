import { beforeEach, vi } from "vitest";

/**
 * No test may reach the network. A test that forgets to mock a request (the lazy namespace
 * load added in 3.9.0 is one more GET on the first miss of a namespace) gets an immediate,
 * non-retried 404 instead of a call to the real API. Suites that test the transport stub
 * `fetch` themselves, which replaces this one.
 */
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "network disabled in tests" }), { status: 404 }))
  );
});
