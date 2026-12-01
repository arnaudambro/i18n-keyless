"""Lazy namespaces, the namespace LRU, load_namespace() and the usage delta.

Mirrors packages/node/__tests__/lazy-namespaces.test.ts.
"""

from __future__ import annotations

import importlib
import json
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

import i18n_keyless as i18n
from i18n_keyless.http import HttpRequest, HttpResponse

from conftest import API, FakeTransport, json_response, make_client, translate_envelope

# `i18n_keyless.client` is the shared instance; the module is reached by its full name.
client_module = importlib.import_module("i18n_keyless.client")

BOOT = {"fr": {}, "en": {"Bonjour": "Hello"}, "es": {}}


def dictionary(translations: Dict[str, str], etag: Optional[str] = None) -> HttpResponse:
    body = {"ok": True, "data": {"translations": translations, "uniqueId": None, "lastRefresh": "1"}, "error": "", "message": ""}
    return json_response(body, headers={"ETag": etag} if etag else None)


def one_language_gets(transport: FakeTransport) -> List[HttpRequest]:
    return [r for r in transport.gets() if not r.url.split("?", 1)[0].endswith("/translate/")]


def urls(requests: List[HttpRequest]) -> List[str]:
    return [r.url for r in requests]


# -- lazy namespace loading --------------------------------------------------------------


def test_loads_the_dictionary_once_and_posts_nothing_for_a_key_it_holds() -> None:
    transport = FakeTransport(all_languages=BOOT, namespaces={"product-1": {"en": {"Chaussure": "Shoe", "Taille": "Size"}}})
    client = make_client(transport)

    assert client.t_or_raise("Chaussure", "en", namespace="product-1") == "Shoe"
    assert client.t_or_raise("Taille", "en", namespace="product-1") == "Size"

    assert urls(one_language_gets(transport)) == [f"{API}/translate/en?last_refresh=&namespace=product-1"]
    assert transport.posts() == []


def test_concurrent_first_calls_share_one_get() -> None:
    gate = threading.Event()

    def slow(request: HttpRequest) -> Any:
        if request.method == "GET" and "/translate/en" in request.url:
            gate.wait(5)
        return None

    transport = FakeTransport(all_languages=BOOT, namespaces={"product-1": {"en": {"Chaussure": "Shoe"}}}, on_request=slow)
    client = make_client(transport)
    results: List[str] = []
    threads = [threading.Thread(target=lambda: results.append(client.t("Chaussure", "en", namespace="product-1"))) for _ in range(20)]
    for thread in threads:
        thread.start()
    time.sleep(0.05)
    gate.set()
    for thread in threads:
        thread.join()

    assert results == ["Shoe"] * 20
    assert len(one_language_gets(transport)) == 1
    assert transport.posts() == []


def test_loads_each_language_on_its_own_and_only_the_languages_served() -> None:
    transport = FakeTransport(all_languages=BOOT, namespaces={"product-1": {"en": {"Chaussure": "Shoe"}, "es": {"Chaussure": "Zapato"}}})
    client = make_client(transport)

    assert client.t("Chaussure", "en", namespace="product-1") == "Shoe"
    assert client.t("Chaussure", "es", namespace="product-1") == "Zapato"

    assert urls(one_language_gets(transport)) == [
        f"{API}/translate/en?last_refresh=&namespace=product-1",
        f"{API}/translate/es?last_refresh=&namespace=product-1",
    ]


def test_posts_a_key_the_loaded_dictionary_lacks_once_and_caches_it_in_the_namespace() -> None:
    transport = FakeTransport(all_languages=BOOT, translation={"fr": "Nouveau", "en": "New", "es": "Nuevo"})
    client = make_client(transport)

    assert client.t_or_raise("Nouveau", "en", namespace="product-1") == "New"
    assert client.t_or_raise("Nouveau", "en", namespace="product-1") == "New"
    client.wait_idle(5)

    assert len(one_language_gets(transport)) == 1
    assert len(transport.posts()) == 1
    # A lazily loaded namespace is not refetched in all languages after the miss.
    assert urls(transport.gets()) == [f"{API}/translate/?last_refresh=", f"{API}/translate/en?last_refresh=&namespace=product-1"]
    # The other namespaces never see it.
    assert client.translations("en") == {"Bonjour": "Hello"}
    assert client.t("Nouveau", "en", namespace="product-2") == "New"
    assert len(transport.posts()) == 2


def test_keeps_only_the_languages_the_bucket_serves_from_a_post_answer() -> None:
    transport = FakeTransport(all_languages=BOOT, translation={"en": "New", "es": "Nuevo"})
    client = make_client(transport)

    client.t("Nouveau", "en", namespace="product-1")
    assert client.translations("es", "product-1") == {}
    # "es" was not served yet: its dictionary is loaded at its first call, not taken from the POST.
    transport.namespaces = {"product-1": {"es": {"Nouveau": "Nuevo (dictionary)"}}}
    assert client.t("Nouveau", "es", namespace="product-1") == "Nuevo (dictionary)"
    assert len(transport.posts()) == 1


def test_finds_a_ugc_key_by_its_raw_text_in_the_loaded_dictionary() -> None:
    transport = FakeTransport(all_languages=BOOT, namespaces={"ugc-provider-7": {"en": {"Hola mundo": "Hello world"}}})
    client = make_client(transport)

    text = client.t("Hola mundo", "en", namespace="ugc-provider-7", origin_language="es", unpersisted_namespace=True)
    assert text == "Hello world"
    assert transport.posts() == []


def test_a_failed_load_falls_back_to_the_post_and_is_not_retried_at_every_miss() -> None:
    def broken(request: HttpRequest) -> Any:
        if request.method == "GET" and "/translate/en" in request.url:
            return HttpResponse(404, "Not Found")
        return None

    transport = FakeTransport(all_languages=BOOT, on_request=broken)
    client = make_client(transport)

    assert client.t_or_raise("Chaussure", "en", namespace="product-1") == "Chaussure"
    assert client.t_or_raise("Taille", "en", namespace="product-1") == "Taille"

    assert len(one_language_gets(transport)) == 1
    assert len(transport.posts()) == 2


def test_survives_a_load_that_raises() -> None:
    transport = FakeTransport(all_languages=BOOT, translation={"en": "Shoe"})
    client = make_client(transport)
    assert client.api is not None
    original = client.api.fetch_dictionary

    def boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("boom")

    client.api.fetch_dictionary = boom  # type: ignore[method-assign]
    try:
        assert client.t_or_raise("Chaussure", "en", namespace="product-1") == "Shoe"
    finally:
        client.api.fetch_dictionary = original  # type: ignore[method-assign]


def test_never_loads_the_default_namespace_the_primary_language_or_with_custom_handlers() -> None:
    transport = FakeTransport(all_languages=BOOT, translation={"en": "Hi"})
    client = make_client(transport)

    assert client.t("Bonjour", "en") == "Hello"
    assert client.t("Salut", "en") == "Hi"
    assert client.t("Chaussure", "fr", namespace="product-1") == "Chaussure"
    assert one_language_gets(transport) == []

    custom = FakeTransport(on_request=lambda r: pytest.fail("no HTTP with handlers"))
    handled = make_client(
        custom,
        handle_translate=lambda key: {"ok": True, "data": {"translation": {"en": "Shoe"}}},
        get_all_translations_for_all_languages=lambda: {"ok": True, "data": {"translations": {}}},
    )
    assert handled.t("Chaussure", "en", namespace="product-1") == "Shoe"
    assert handled.loaded_namespaces() == []


def test_force_temporary_never_loads() -> None:
    transport = FakeTransport(all_languages=BOOT, translation={"en": "Shoe!"})
    client = make_client(transport)
    assert client.t("Chaussure", "en", namespace="product-1", force_temporary={"en": "Shoe!"}) == "Shoe!"
    assert one_language_gets(transport) == []
    assert len(transport.posts()) == 1


def test_a_configured_default_namespace_is_the_boot_namespace() -> None:
    transport = FakeTransport(all_languages=BOOT)
    client = make_client(transport, default_namespace="server")
    assert client.t("Bonjour", "en", namespace="server") == "Hello"
    assert one_language_gets(transport) == []


def test_does_not_load_a_pair_the_bundle_covers(tmp_path: Path) -> None:
    manifest = {
        "primaryLanguage": "fr",
        "languages": ["en", "fr"],
        "exportedAt": "1",
        "namespaces": {"product-1": {"lastRefresh": "1", "languages": ["en"]}},
    }
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (tmp_path / "product-1").mkdir()
    (tmp_path / "product-1" / "en.json").write_text(json.dumps({"Chaussure": "Shoe"}), encoding="utf-8")
    transport = FakeTransport(all_languages=BOOT)
    client = make_client(transport, supported=["fr", "en"], bundle_path=tmp_path)

    assert client.t("Chaussure", "en", namespace="product-1") == "Shoe"
    assert one_language_gets(transport) == []


def test_drops_the_least_recently_used_namespace_past_max_namespaces() -> None:
    def per_namespace(request: HttpRequest) -> Any:
        if request.method == "GET" and "namespace=" in request.url:
            return dictionary({"Chaussure": f"Shoe {request.url.split('namespace=')[1]}"})
        return None

    transport = FakeTransport(all_languages=BOOT, on_request=per_namespace)
    client = make_client(transport, max_namespaces=2)

    def t(namespace: str) -> str:
        return client.t_or_raise("Chaussure", "en", namespace=namespace)

    t("product-1")
    t("product-2")
    t("product-1")  # product-1 becomes the most recent, product-2 the oldest
    t("product-3")  # evicts product-2
    assert len(one_language_gets(transport)) == 3
    assert client.loaded_namespaces() == ["product-1", "product-3"]

    assert t("product-1") == "Shoe product-1"
    assert len(one_language_gets(transport)) == 3
    assert t("product-2") == "Shoe product-2"
    assert len(one_language_gets(transport)) == 4
    assert transport.posts() == []


def test_max_namespaces_below_one_means_the_default() -> None:
    client = make_client(max_namespaces=0)
    assert client._max_namespaces() == i18n.DEFAULT_MAX_NAMESPACES == 1000  # noqa: SLF001


def test_primary_en_target_fr() -> None:
    """The primary is not the default `fr` of every fixture: `fr` is the language loaded."""
    transport = FakeTransport(all_languages={"en": {}, "fr": {}}, namespaces={"product-1": {"fr": {"Shoe": "Chaussure"}}})
    client = make_client(transport, primary="en", supported=["en", "fr"])

    assert client.t("Shoe", "en", namespace="product-1") == "Shoe"
    assert one_language_gets(transport) == []
    assert client.t("Shoe", "fr", namespace="product-1") == "Chaussure"
    assert urls(one_language_gets(transport)) == [f"{API}/translate/fr?last_refresh=&namespace=product-1"]
    assert transport.posts() == []

    other = FakeTransport(all_languages={"en": {}, "fr": {}}, namespaces={"product-2": {"fr": {"Shoe": "Chaussure"}}})
    preloaded = make_client(other, primary="en", supported=["en", "fr"])
    preloaded.load_namespace("product-2")
    assert urls(one_language_gets(other)) == [f"{API}/translate/fr?last_refresh=&namespace=product-2"]


# -- load_namespace ----------------------------------------------------------------------


def test_load_namespace_loads_every_supported_language_but_the_primary() -> None:
    transport = FakeTransport(all_languages=BOOT, namespaces={"product-1": {"en": {"Chaussure": "Shoe"}, "es": {"Chaussure": "Zapato"}}})
    client = make_client(transport)

    client.load_namespace("product-1")
    assert sorted(urls(one_language_gets(transport))) == [
        f"{API}/translate/en?last_refresh=&namespace=product-1",
        f"{API}/translate/es?last_refresh=&namespace=product-1",
    ]

    assert client.t("Chaussure", "es", namespace="product-1") == "Zapato"
    assert len(one_language_gets(transport)) == 2
    assert transport.posts() == []


def test_load_namespace_loads_the_languages_asked_and_revalidates_with_the_etag() -> None:
    answers = iter([dictionary({"Chaussure": "Shoe"}, 'W/"1"'), HttpResponse(304, "Not Modified")])

    def scripted(request: HttpRequest) -> Any:
        return next(answers) if request.method == "GET" and "/translate/en" in request.url else None

    transport = FakeTransport(all_languages=BOOT, on_request=scripted)
    client = make_client(transport)

    client.load_namespace("product-1", ["en"])
    client.load_namespace("product-1", ["en"])

    first, second = one_language_gets(transport)
    assert "If-None-Match" not in first.headers
    assert second.url == f"{API}/translate/en?namespace=product-1"
    assert second.headers["If-None-Match"] == 'W/"1"'
    assert client.t("Chaussure", "en", namespace="product-1") == "Shoe"
    assert transport.posts() == []


def test_load_namespace_refreshes_the_default_namespace() -> None:
    state = {"gets": 0}

    def edited(request: HttpRequest) -> Any:
        if request.method == "GET":
            state["gets"] += 1
            if state["gets"] > 1:
                return json_response({"ok": True, "data": {"translations": {"en": {"Bonjour": "Hi there"}}}, "error": "", "message": ""})
        return None

    transport = FakeTransport(all_languages=BOOT, on_request=edited)
    client = make_client(transport)
    client.load_namespace("default")
    assert urls(transport.gets()) == [f"{API}/translate/?last_refresh=", f"{API}/translate/?last_refresh="]
    assert client.t("Bonjour", "en") == "Hi there"


def test_load_namespace_does_nothing_before_init_and_never_raises() -> None:
    client = i18n.I18nKeyless()
    client.load_namespace("product-1")  # logged, not raised
    i18n.reset()
    i18n.load_namespace("product-1")


# -- usage: only the delta travels -------------------------------------------------------


def usage_bodies(transport: FakeTransport) -> List[Dict[str, Any]]:
    return [body["translationsUsageByNamespace"] for body in transport.bodies("/translate/last-used-translations")]


def test_usage_sends_each_key_once_then_only_the_keys_recorded_since() -> None:
    transport = FakeTransport(all_languages=BOOT)
    client = make_client(transport, usage_flush_ms=60_000)

    client.t("Bonjour", "fr")
    client.flush_usage()
    client.t("Bonjour", "fr")  # same day: not recorded again
    client.t("Merci", "fr")
    client.flush_usage()
    assert client.flush_usage() is None  # nothing new: no POST

    bodies = usage_bodies(transport)
    assert len(bodies) == 2
    assert list(bodies[0]["default"]) == ["Bonjour"]
    assert list(bodies[1]["default"]) == ["Merci"]


def test_usage_of_a_failed_flush_is_sent_again_with_the_next_one() -> None:
    state = {"usage": 0}

    def fail_first(request: HttpRequest) -> Any:
        if request.method == "POST" and request.url.endswith("/last-used-translations"):
            state["usage"] += 1
            if state["usage"] == 1:
                return json_response({"ok": False, "error": "quota"})
        return None

    transport = FakeTransport(all_languages=BOOT, on_request=fail_first)
    client = make_client(transport, usage_flush_ms=60_000)

    client.t("Bonjour", "fr")
    client.flush_usage()
    client.t("Merci", "fr")
    client.flush_usage()

    assert sorted(usage_bodies(transport)[1]["default"]) == ["Bonjour", "Merci"]
    assert client.pending_usage() == {}


def test_usage_of_a_raising_handler_is_kept() -> None:
    calls: List[Any] = []

    def handler(bucket: Any) -> Any:
        calls.append(bucket)
        if len(calls) == 1:
            raise RuntimeError("down")
        return {"ok": True}

    client = make_client(FakeTransport(all_languages=BOOT), send_translations_usage=handler, usage_flush_ms=60_000)
    client.t("Bonjour", "fr")
    assert client.flush_usage() is None
    assert list(client.pending_usage()["default"]) == ["Bonjour"]
    client.flush_usage()
    assert list(calls[1]) == ["Bonjour"]
    assert client.pending_usage() == {}


def test_a_restored_entry_never_overwrites_a_newer_date(monkeypatch: pytest.MonkeyPatch) -> None:
    client = make_client(FakeTransport(all_languages=BOOT), usage_flush_ms=60_000)
    client._usage = {"default": {"Bonjour": "2026-12-02"}}  # noqa: SLF001 (recorded during the POST)
    client._restore_pending_usage({"default": {"Bonjour": "2026-12-01", "Merci": "2026-12-01"}})  # noqa: SLF001
    assert client.pending_usage() == {"default": {"Bonjour": "2026-12-02", "Merci": "2026-12-01"}}


def test_usage_records_a_key_again_the_next_utc_day(monkeypatch: pytest.MonkeyPatch) -> None:
    day = {"value": "2026-12-01"}
    monkeypatch.setattr(client_module, "_today", lambda: day["value"])
    transport = FakeTransport(all_languages=BOOT)
    client = make_client(transport, usage_flush_ms=60_000)

    client.t("Bonjour", "fr")
    client.flush_usage()
    day["value"] = "2026-12-02"
    client.t("Bonjour", "fr")
    client.flush_usage()

    assert usage_bodies(transport)[1] == {"default": {"Bonjour": "2026-12-02"}}
