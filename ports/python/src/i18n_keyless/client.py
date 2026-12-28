"""The translation client: the node SDK's behaviour (PROTOCOL.md, section 13) in Python.

One in-memory store per (namespace, language). The default namespace is filled by
``GET /translate/`` at :meth:`I18nKeyless.init`; every other namespace is loaded lazily, one
language at a time, at its first miss (``GET /translate/<lang>?namespace=...``), and held in
an LRU bounded by ``max_namespaces``. A synchronous :meth:`I18nKeyless.t` POSTs a key still
missing on the spot (at most 30 in flight, concurrent misses of one key collapsed into one
request), the default namespace is refetched once the queue drains, and the usage recorded
since the last successful flush is sent on a 10 s debounce from a daemon thread.

A request handler calls :meth:`t`: it never raises and falls back to the source text. A
script or a build step calls :meth:`t_or_raise`: a failed request is an error there, not a
page in the wrong language.
"""

from __future__ import annotations

import copy
import logging
import os
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Set, Union

from .bundle import (
    BundleManifest,
    BundleSeed,
    StoredSeed,
    bundle_covers,
    bundle_covers_namespace,
    bundle_languages,
    bundle_last_refresh,
    bundle_namespaces,
    merge_bundle_with_storage,
    read_bundle_file,
    read_manifest,
)
from .http import (
    RETRY_DELAYS_MS,
    TIMEOUT_MS,
    ApiClient,
    Transport,
    etag_cache_key,
)
from .langs import AVAILABLE_LANGS
from .text import (
    DEFAULT_NAMESPACE,
    apply_replace,
    resolve_namespace,
    resolve_origin_language,
    storage_key_for,
)

log = logging.getLogger("i18n_keyless")

#: At most this many ``POST /translate`` in flight at once, process-wide (the SDK queue).
CONCURRENCY = 30
#: Usage is POSTed at most once per window, like the node SDK: only the keys recorded since
#: the last successful POST travel.
USAGE_FLUSH_MS = 10_000
#: How many lazily loaded namespaces are held in memory before the least recently used one
#: is dropped (and loaded again at its next miss).
DEFAULT_MAX_NAMESPACES = 1000

# What a `handle_translate` / `get_all_translations_for_all_languages` /
# `send_translations_usage` handler returns: the same envelopes the API sends.
Handler = Callable[..., Mapping[str, Any]]


class TranslationError(Exception):
    """A ``POST /translate`` that failed, raised by :meth:`I18nKeyless.t_or_raise` only.

    ``__cause__`` carries the underlying failure when there is one. :meth:`I18nKeyless.t`
    swallows it after logging and returns the source text instead.
    """


class NotInitialized(RuntimeError):
    """:meth:`I18nKeyless.t_or_raise` was called before :meth:`I18nKeyless.init`."""


@dataclass
class Config:
    """What :func:`i18n_keyless.init` takes. Only ``api_key``, ``primary`` and ``supported``
    are required in the common case.

    The three network modes, in priority order: a custom handler when given, else the
    self-hosted ``api_url``, else the official service. ``api_key`` is sent in every mode.
    """

    #: Your project's key: https://i18n-keyless.com/#get-api-key
    api_key: str = ""
    #: The language the source strings are written in (``en``, ``fr``, ``pt-BR``...).
    primary: str = ""
    #: Every language the app serves. A new string is translated into all of them at once,
    #: and the API stores the list as the project's languages.
    supported: Sequence[str] = ()
    #: A self-hosted backend or a proxy that speaks the wire format. No trailing slash.
    api_url: Optional[str] = None
    #: The namespace of every call that passes none. Absent means ``default``.
    default_namespace: Optional[str] = None
    #: The directory of a precompiled bundle (``manifest.json`` plus one
    #: ``<namespace>/<lang>.json`` per dictionary, from the MCP ``export_bundle`` tool or
    #: ``GET /translate/bundle``). :meth:`I18nKeyless.init` reads every dictionary the manifest
    #: lists into the store and skips the boot fetch of a namespace the manifest covers. A
    #: key the bundle does not hold still misses and POSTs as usual.
    bundle_path: Optional[Union[str, "os.PathLike[str]"]] = None
    #: Log every step at DEBUG level on the ``i18n_keyless`` logger.
    debug: bool = False
    #: Called once at init with the primary language.
    on_init: Optional[Callable[[str], None]] = None
    #: ``handle_translate(key)`` replaces ``POST /translate``. It receives the key only.
    handle_translate: Optional[Handler] = None
    #: ``get_all_translations_for_all_languages()`` replaces ``GET /translate/``.
    get_all_translations_for_all_languages: Optional[Handler] = None
    #: ``send_translations_usage(default_bucket)`` replaces the usage POST. It receives the
    #: ``default`` namespace's map only (or ``{}``), like the JavaScript SDKs call it.
    send_translations_usage: Optional[Handler] = None
    timeout_ms: int = TIMEOUT_MS
    retry_delays_ms: Sequence[int] = RETRY_DELAYS_MS
    concurrency: int = CONCURRENCY
    usage_flush_ms: int = USAGE_FLUSH_MS
    #: How many namespaces other than the default one are held in memory. Past it, the least
    #: recently used one is dropped with its ETags and loaded again at its next miss. The
    #: default namespace is never dropped. A value below 1 means the default (1000).
    max_namespaces: int = DEFAULT_MAX_NAMESPACES
    #: The HTTP transport. Tests script it; an app never needs to.
    transport: Optional[Transport] = None

    @property
    def languages(self) -> Dict[str, Any]:
        """The ``languages`` block as the JavaScript SDKs spell it."""
        return {"primary": self.primary, "supported": list(self.supported)}


@dataclass(frozen=True)
class Miss:
    """A key that must be sent to the API, and the namespace to refetch afterwards."""

    key: str
    context: Optional[str]
    storage_key: str
    namespace: str
    unpersisted: bool
    origin_language: Optional[str]
    force_temporary: Optional[Mapping[str, str]]
    #: The language this call renders, sent as ``priorityLanguage``: the API writes it first
    #: and answers without waiting for the others.
    lang: str = ""


@dataclass(frozen=True)
class Lookup:
    """What the synchronous resolution returns now, before any request leaves."""

    #: The text to render now: the stored translation, or the key.
    text: str
    #: The translate request to make, or ``None`` on a hit.
    miss: Optional[Miss]


@dataclass
class _Pending:
    """One in-flight ``POST /translate`` shared by every concurrent miss of the same key."""

    done: threading.Event = field(default_factory=threading.Event)
    result: Dict[str, str] = field(default_factory=dict)
    error: Optional[BaseException] = None


@dataclass
class _NamespaceBucket:
    """The lazily loaded dictionaries of one namespace other than the default one."""

    #: The languages whose dictionary was fetched (or whose fetch failed: never retried).
    loaded: Set[str] = field(default_factory=set)
    #: language -> storage key -> text.
    translations: Dict[str, Dict[str, str]] = field(default_factory=dict)
    #: language -> ETag, dropped with the bucket on eviction.
    etags: Dict[str, str] = field(default_factory=dict)


def _today() -> str:
    """The UTC calendar date, ``YYYY-MM-DD``: the value of a usage entry."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _known_languages_only(translation: Any) -> Dict[str, str]:
    """The non-empty strings of a translation row, for the languages we know.

    The API returns the whole stored row. Its ``languages`` map is the authoritative
    per-language view (the flat top-level keys are the v2 shape, whose ``id`` is the numeric
    row id, not Indonesian): read from ``languages`` when it is there, and only from the
    flat keys when a custom handler or a mock answers the flat shape alone.
    """
    if not isinstance(translation, dict):
        return {}
    row = translation.get("languages")
    source = row if isinstance(row, dict) else translation
    return {lang: text for lang, text in source.items() if lang in AVAILABLE_LANGS and isinstance(text, str) and text}


class I18nKeyless:
    """A translation client. The module-level functions drive one shared instance."""

    def __init__(self) -> None:
        self._config: Optional[Config] = None
        self.api: Optional[ApiClient] = None
        self._lock = threading.RLock()
        #: namespace -> language -> storage key -> text. The namespace dimension is the one
        #: difference from the node store: the same source text may translate differently in
        #: two namespaces, and each namespace is fetched on its own.
        self._translations: Dict[str, Dict[str, Dict[str, str]]] = {}
        #: The lazily loaded namespaces (every one but the default), in LRU order: a touched
        #: bucket moves to the end, the first one is dropped past ``max_namespaces``.
        self._buckets: "OrderedDict[str, _NamespaceBucket]" = OrderedDict()
        #: In-flight dictionary loads, keyed ``namespace + "\0" + lang``.
        self._namespace_loads: Dict[str, threading.Event] = {}
        self._manifest: Optional[BundleManifest] = None
        #: The usage recorded since the last successful flush (pending, not sent yet).
        self._usage: Dict[str, Dict[str, str]] = {}
        #: The keys already recorded today, ``namespace + "\0" + storage key``: a hot key
        #: enters the pending map once a day. Emptied when the UTC date changes.
        self._usage_recorded_today: Set[str] = set()
        self._usage_day = ""
        self._etags: Dict[str, str] = {}
        self._in_flight: Dict[str, _Pending] = {}
        self._active_posts = 0
        self._namespaces_to_fetch: Dict[str, bool] = {}
        self._semaphore = threading.Semaphore(CONCURRENCY)
        self._usage_timer: Optional[threading.Timer] = None
        self._refetch_thread: Optional[threading.Thread] = None

    # -- configuration -----------------------------------------------------------------

    @property
    def config(self) -> Optional[Config]:
        return self._config

    def init(self, config: Config) -> Config:
        """Validate the config, then load every language of the default namespace.

        Blocks for one ``GET /translate/`` (10 s timeout, retried twice): call it once at
        process start, before the first request is served. A failed fetch is logged and the
        store starts empty: every string is then translated on its first miss.

        With ``bundle_path`` (PROTOCOL.md, section 7.4) every ``(namespace, lang)`` of the
        manifest is read from the files first, and the boot fetch is skipped when the
        manifest covers the default namespace. A missing or malformed ``manifest.json`` is a
        configuration error (:class:`~i18n_keyless.bundle.BundleError`).
        """
        if not config.primary:
            raise ValueError("i18n-keyless: primary is required")
        if not config.supported:
            raise ValueError("i18n-keyless: supported languages are required")
        if not (config.get_all_translations_for_all_languages and config.handle_translate):
            if not config.api_key and not config.api_url:
                raise ValueError(
                    "i18n-keyless: you didn't provide an api_key nor an api_url nor a handle_translate + "
                    "get_all_translations_for_all_languages function. You need to provide one of them to make i18n-keyless work"
                )
        manifest: Optional[BundleManifest] = read_manifest(config.bundle_path) if config.bundle_path is not None else None
        with self._lock:
            self.reset()
            self._config = config
            self._semaphore = threading.Semaphore(config.concurrency)
            self.api = ApiClient(
                config.api_key,
                config.api_url,
                timeout_ms=config.timeout_ms,
                retry_delays_ms=config.retry_delays_ms,
                transport=config.transport,
            )
            self._translations = {}
            self._manifest = manifest
        if config.on_init:
            config.on_init(config.primary)
        if manifest is not None:
            assert config.bundle_path is not None
            self._seed_from_bundle(config.bundle_path, manifest)
        # The boot fetch targets the configured namespace, otherwise a project using
        # `default_namespace` boots with the (empty) default one and every key misses.
        boot_namespace = config.default_namespace or DEFAULT_NAMESPACE
        if bundle_covers_namespace(manifest, boot_namespace):
            if config.debug:
                log.debug("i18n-keyless: namespace %s seeded from the bundle, boot fetch skipped", boot_namespace)
        else:
            self._refetch(boot_namespace)
        return config

    # -- the precompiled bundle --------------------------------------------------------

    def _seed_from_bundle(self, bundle_path: Union[str, "os.PathLike[str]"], manifest: BundleManifest) -> None:
        """Read every ``(namespace, lang)`` the manifest lists into the store.

        A file that is missing or malformed is logged and its pair treated as not covered
        (the boot fetch of its namespace is still skipped, like the node SDK: coverage is
        the manifest's). The precedence rule of PROTOCOL.md 7.4 is applied against what the
        store holds for the pair: this port persists nothing and knows no cursor for it, so
        at init the bundle is always the base and wins.
        """
        for namespace in bundle_namespaces(manifest):
            for lang in bundle_languages(manifest, namespace):
                if lang not in AVAILABLE_LANGS or not bundle_covers(manifest, namespace, lang):
                    continue
                dictionary = read_bundle_file(bundle_path, namespace, lang)
                if dictionary is None:
                    continue
                seed = BundleSeed(dictionary, bundle_last_refresh(manifest, namespace))
                with self._lock:
                    bucket = self._translations.setdefault(namespace, {})
                    held = bucket.get(lang)
                    stored = StoredSeed(dict(held), None, lang) if held else None
                    merged = merge_bundle_with_storage(seed, stored, lang)
                    bucket.setdefault(lang, {}).update(merged.translations)

    def reset(self) -> None:
        """Forget the config, the store, the usage and every timer. For tests and reloads."""
        with self._lock:
            if self._usage_timer is not None:
                self._usage_timer.cancel()
                self._usage_timer = None
            self._config = None
            self.api = None
            self._translations = {}
            self._buckets = OrderedDict()
            self._namespace_loads = {}
            self._manifest = None
            self._usage = {}
            self._usage_recorded_today = set()
            self._usage_day = ""
            self._etags = {}
            self._in_flight = {}
            self._active_posts = 0
            self._namespaces_to_fetch = {}

    def get_supported_languages(self) -> Sequence[str]:
        return list(self._require_config().supported)

    def _require_config(self) -> Config:
        if self._config is None or self.api is None:
            raise NotInitialized("i18n-keyless: init() has not been called")
        return self._config

    # -- resolution ------------------------------------------------------------------

    def lookup(
        self,
        key: str,
        lang: str,
        *,
        context: Optional[str] = None,
        namespace: Optional[str] = None,
        force_temporary: Optional[Mapping[str, str]] = None,
        origin_language: Optional[str] = None,
        unpersisted_namespace: bool = False,
    ) -> Lookup:
        """The synchronous resolution of one text, with no request (PROTOCOL.md, section 5).

        Pure: it reads the store and says what to render now and whether a translate
        request must follow. :meth:`t` is this plus the request.
        """
        config = self._require_config()
        if not key:
            return Lookup("", None)
        resolved_namespace = resolve_namespace(namespace, config.default_namespace)
        origin = resolve_origin_language(origin_language, config.primary)
        storage_key = storage_key_for(key, context)
        # The language the key is already written in: the primary language, except for user
        # generated content. When the current language is that one, the key renders as-is:
        # no lookup and, above all, no request.
        source_language = origin or config.primary
        if lang == source_language:
            return Lookup(key, None)
        translation = self._lookup_stored(resolved_namespace, lang, storage_key)
        forced = bool(force_temporary and force_temporary.get(lang))
        if translation and not forced:
            return Lookup(translation, None)
        miss = Miss(key, context or None, storage_key, resolved_namespace, unpersisted_namespace, origin, force_temporary, lang)
        return Lookup(translation or key, miss)

    def t(
        self,
        key: str,
        lang: str,
        *,
        context: Optional[str] = None,
        namespace: Optional[str] = None,
        replace: Optional[Mapping[str, str]] = None,
        force_temporary: Optional[Mapping[str, str]] = None,
        origin_language: Optional[str] = None,
        unpersisted_namespace: bool = False,
        debug: bool = False,
    ) -> str:
        """Translate ``key`` into ``lang``, translating it through the API on a miss.

        Never raises: before :meth:`init`, when the request fails, or when a custom handler
        raises, the source text (with ``replace`` applied) is returned and the failure is
        logged. Blocks for the request
        on a miss, so a page is complete when it is served: no flash of source text.
        """
        try:
            return self._resolve(
                key,
                lang,
                context=context,
                namespace=namespace,
                replace=replace,
                force_temporary=force_temporary,
                origin_language=origin_language,
                unpersisted_namespace=unpersisted_namespace,
                debug=debug,
            )
        except NotInitialized:
            log.warning("i18n-keyless: t() called before init(), returning the source text")
        except Exception as error:  # noqa: BLE001 (a request handler must never fail on a translation)
            log.error('i18n-keyless: translation failed for key "%s": %s', key, error)
        return apply_replace(key, replace)

    def t_or_raise(
        self,
        key: str,
        lang: str,
        *,
        context: Optional[str] = None,
        namespace: Optional[str] = None,
        replace: Optional[Mapping[str, str]] = None,
        force_temporary: Optional[Mapping[str, str]] = None,
        origin_language: Optional[str] = None,
        unpersisted_namespace: bool = False,
        debug: bool = False,
    ) -> str:
        """Same as :meth:`t`, but a failed request raises :class:`TranslationError`.

        For a script or a build step, where the wrong language is worse than a crash.
        """
        return self._resolve(
            key,
            lang,
            context=context,
            namespace=namespace,
            replace=replace,
            force_temporary=force_temporary,
            origin_language=origin_language,
            unpersisted_namespace=unpersisted_namespace,
            debug=debug,
        )

    def _resolve(
        self,
        key: str,
        lang: str,
        *,
        context: Optional[str],
        namespace: Optional[str],
        replace: Optional[Mapping[str, str]],
        force_temporary: Optional[Mapping[str, str]],
        origin_language: Optional[str],
        unpersisted_namespace: bool,
        debug: bool,
    ) -> str:
        config = self._require_config()
        if not key:
            return ""
        verbose = debug or config.debug
        resolved_namespace = resolve_namespace(namespace, config.default_namespace)
        storage_key = storage_key_for(key, context)
        # Usage is recorded on every call, primary language included, so the API never
        # prunes a key that only ever renders in its source language. A transient
        # (unpersisted) namespace is never reported.
        if not unpersisted_namespace:
            self._record_usage(resolved_namespace, storage_key)
        lookup = self.lookup(
            key,
            lang,
            context=context,
            namespace=namespace,
            force_temporary=force_temporary,
            origin_language=origin_language,
            unpersisted_namespace=unpersisted_namespace,
        )
        if lookup.miss is None:
            if verbose:
                log.debug('i18n-keyless: "%s" resolved from the store in %s', storage_key, lang)
            return apply_replace(lookup.text, replace)
        miss = lookup.miss
        forced = bool(force_temporary and force_temporary.get(lang))
        # First miss in this (namespace, language): download its whole dictionary once, then
        # look again. Only a key the API does not have yet goes on to POST.
        if not forced and self._can_load_lazily(miss.namespace, lang):
            self._load_namespace_language(miss.namespace, lang)
            loaded = self._lookup_stored(miss.namespace, lang, storage_key)
            if loaded:
                if verbose:
                    log.debug('i18n-keyless: "%s" found after loading namespace %s in %s', storage_key, miss.namespace, lang)
                return apply_replace(loaded, replace)
        if verbose:
            log.debug('i18n-keyless: "%s" missing in %s, translating now', storage_key, lang)
        translated = self._translate_now(miss)
        text = translated.get(lang)
        if text and self._uses_buckets(miss.namespace):
            # The shared POST cached only the languages the bucket already held; add the one
            # this caller serves (another caller may have waited on the same POST in another).
            self._cache_in_bucket(miss.namespace, lang, storage_key, text)
        return apply_replace(text or key, replace)

    # -- lazy namespaces ---------------------------------------------------------------

    def _is_boot_namespace(self, namespace: str) -> bool:
        """The namespace :meth:`init` loads. Never lazy, never evicted."""
        config = self._config
        return namespace == ((config.default_namespace if config else None) or DEFAULT_NAMESPACE)

    def _api_mode(self) -> bool:
        """True without custom handlers: the official service or a self-hosted ``api_url``."""
        config = self._config
        return config is not None and not config.handle_translate and not config.get_all_translations_for_all_languages

    def _uses_buckets(self, namespace: str) -> bool:
        """True when ``namespace`` is held in a lazily loaded, evictable bucket."""
        return self._api_mode() and not self._is_boot_namespace(namespace)

    def _is_lazy(self, namespace: str, lang: str) -> bool:
        """True when ``(namespace, lang)`` is served by a lazy load (loaded or not)."""
        return self._uses_buckets(namespace) and not bundle_covers(self._manifest, namespace, lang)

    def _can_load_lazily(self, namespace: str, lang: str) -> bool:
        with self._lock:
            bucket = self._buckets.get(namespace)
            return self._is_lazy(namespace, lang) and not (bucket is not None and lang in bucket.loaded)

    def _max_namespaces(self) -> int:
        configured = self._config.max_namespaces if self._config is not None else DEFAULT_MAX_NAMESPACES
        return configured if isinstance(configured, int) and configured >= 1 else DEFAULT_MAX_NAMESPACES

    def _touch_bucket(self, namespace: str, create: bool = False) -> Optional[_NamespaceBucket]:
        """The bucket of a namespace (created when asked), marked most recently used.

        Past ``max_namespaces`` the least recently used bucket is dropped, with its ETags.
        Call with the lock held.
        """
        bucket = self._buckets.get(namespace)
        if bucket is not None:
            self._buckets.move_to_end(namespace)
            return bucket
        if not create:
            return None
        bucket = _NamespaceBucket()
        self._buckets[namespace] = bucket
        maximum = self._max_namespaces()
        while len(self._buckets) > maximum:
            self._buckets.popitem(last=False)
        return bucket

    def _lookup_stored(self, namespace: str, lang: str, storage_key: str) -> str:
        """The stored text of a key: the namespace bucket first, then the boot / bundle store."""
        with self._lock:
            if not self._is_boot_namespace(namespace):
                bucket = self._touch_bucket(namespace)
                text = bucket.translations.get(lang, {}).get(storage_key) if bucket is not None else None
                if text:
                    return text
            return self._translations.get(namespace, {}).get(lang, {}).get(storage_key) or ""

    def _cache_in_bucket(self, namespace: str, lang: str, storage_key: str, text: str) -> None:
        with self._lock:
            bucket = self._touch_bucket(namespace, create=True)
            assert bucket is not None
            bucket.translations.setdefault(lang, {})[storage_key] = text

    def _load_namespace_language(self, namespace: str, lang: str) -> None:
        """Download the dictionary of ``(namespace, lang)`` into its bucket, once.

        Concurrent callers wait on one request. A failed load marks the language as loaded
        anyway: the misses of that namespace then POST one by one, so an API outage never
        turns every miss into a GET plus a POST. Never raises.
        """
        load_id = f"{namespace}\0{lang}"
        with self._lock:
            in_flight = self._namespace_loads.get(load_id)
            if in_flight is None:
                done = threading.Event()
                self._namespace_loads[load_id] = done
                bucket = self._buckets.get(namespace)
                etag = bucket.etags.get(lang) if bucket is not None else None
            api = self.api
        if in_flight is not None:
            in_flight.wait()
            return
        try:
            try:
                if api is None:
                    raise NotInitialized("i18n-keyless: init() has not been called")
                response: Dict[str, Any] = api.fetch_dictionary(lang, namespace, etag, last_refresh="")
            except Exception as error:  # noqa: BLE001 (a failed load falls back to the POST)
                response = {"ok": False, "error": str(error)}
            with self._lock:
                bucket = self._touch_bucket(namespace, create=True)
                assert bucket is not None
                bucket.loaded.add(lang)
                if response.get("notModified"):
                    return
                if not response.get("ok"):
                    log.error('i18n-keyless: could not load namespace "%s" in "%s": %s', namespace, lang, response.get("error"))
                    return
                if response.get("etag"):
                    bucket.etags[lang] = response["etag"]
                if response.get("message"):
                    log.warning("i18n-keyless: %s", response["message"])
                data = response.get("data")
                translations = data.get("translations") if isinstance(data, dict) else None
                if isinstance(translations, dict):
                    held = bucket.translations.setdefault(lang, {})
                    held.update({k: v for k, v in translations.items() if isinstance(k, str) and isinstance(v, str)})
        finally:
            with self._lock:
                self._namespace_loads.pop(load_id, None)
            done.set()

    def load_namespace(self, namespace: str, languages: Optional[Sequence[str]] = None) -> None:
        """Load a namespace into memory ahead of time, so its first calls make no request.

        - The default namespace: every language is fetched again (one ``GET /translate/``)
          and merged, which also refreshes a long-running process with dashboard edits.
        - Any other namespace: one ``GET /translate/<lang>?namespace=...`` per language, in
          parallel. A language already in memory is revalidated with its ETag (a ``304``
          keeps the data), so this also refreshes a namespace. By default every supported
          language except the primary one (whose text is the key itself).

        Never raises: a failed load is logged, and the misses of that namespace POST as before.
        """
        config = self._config
        if config is None or self.api is None:
            log.error("i18n-keyless: load_namespace() called before init()")
            return
        try:
            if self._is_boot_namespace(namespace):
                self._refetch(namespace)
                return
            wanted = list(languages) if languages is not None else [lang for lang in config.supported if lang != config.primary]
            targets = [lang for lang in dict.fromkeys(wanted) if lang in AVAILABLE_LANGS and self._is_lazy(namespace, lang)]
            threads = [
                threading.Thread(target=self._load_namespace_language, args=(namespace, lang), name="i18n-keyless-load", daemon=True)
                for lang in targets
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        except Exception as error:  # noqa: BLE001 (never raises, like the node SDK)
            log.error('i18n-keyless: load_namespace("%s") failed: %s', namespace, error)

    def loaded_namespaces(self) -> List[str]:
        """The lazily loaded namespaces held in memory, least recently used first. For tests."""
        with self._lock:
            return list(self._buckets)

    # -- the translate-on-miss queue ---------------------------------------------------

    def _translate_now(self, miss: Miss) -> Dict[str, str]:
        """Send one miss, sharing the request with every concurrent miss of the same key.

        Returns the translation of every language the API answered, and caches it so the
        key never goes over the wire twice in the lifetime of the process. Raises
        :class:`TranslationError` when the request fails.
        """
        config = self._require_config()
        # Concurrent requests for the same key would otherwise fire N identical POSTs before
        # the first one comes back and fills the store. A `force_temporary` call carries a
        # caller-specific value and is never shared. The language is part of the key: the
        # answer to a `priorityLanguage` POST may hold that language only, so a caller serving
        # another language must send its own.
        dedup_key = f"{miss.namespace}:{miss.lang}:{miss.storage_key}:{miss.origin_language or ''}"
        can_dedup = miss.force_temporary is None
        with self._lock:
            pending = self._in_flight.get(dedup_key) if can_dedup else None
            owner = pending is None
            if owner:
                pending = _Pending()
                if can_dedup:
                    self._in_flight[dedup_key] = pending
                # Remember the namespace so the refetch that follows the batch fetches it,
                # and only it. Last write wins for the `unpersisted` flag, like core. A lazily
                # loaded namespace is not refetched: that GET would download all 48
                # languages into memory, and the POST answer already holds the row.
                if not self._uses_buckets(miss.namespace):
                    self._namespaces_to_fetch[miss.namespace] = miss.unpersisted
                self._active_posts += 1
        assert pending is not None
        if not owner:
            pending.done.wait()
            if pending.error is not None:
                raise TranslationError(str(pending.error)) from pending.error
            return pending.result
        try:
            if config.handle_translate:
                response = config.handle_translate(miss.key)
                pending.result = self._cache_translation(miss.namespace, miss.storage_key, response)
            else:
                with self._semaphore:
                    pending.result = self._post(miss)
        except BaseException as error:
            pending.error = error
            raise
        finally:
            pending.done.set()
            with self._lock:
                if can_dedup:
                    self._in_flight.pop(dedup_key, None)
                self._active_posts -= 1
                drained = self._active_posts == 0 and bool(self._namespaces_to_fetch)
            if drained:
                self._schedule_refetch()
        return pending.result

    def _post(self, miss: Miss) -> Dict[str, str]:
        config = self._require_config()
        assert self.api is not None
        body: Dict[str, Any] = {
            "key": miss.key,
            "languages": list(config.supported),
            "primaryLanguage": config.primary,
        }
        if miss.context:
            body["context"] = miss.context
        # The default namespace is omitted so the wire format is unchanged for a project
        # that uses none; the API treats "no namespace" as the default.
        if miss.namespace != DEFAULT_NAMESPACE:
            body["namespace"] = miss.namespace
        if miss.force_temporary is not None:
            body["forceTemporary"] = dict(miss.force_temporary)
        if miss.origin_language:
            body["originLanguage"] = miss.origin_language
        # The language this call renders: the API writes it first and answers once it is
        # written, so the answer may hold only this language (and the primary one).
        if miss.lang:
            body["priorityLanguage"] = miss.lang
        response = self.api.translate(body)
        if not response.get("ok"):
            raise TranslationError(response.get("error") or f'i18n-keyless: API request failed for key "{miss.key}"')
        if response.get("message"):
            log.warning("i18n-keyless: %s", response["message"])
        return self._cache_post_answer(miss.namespace, miss.storage_key, response)

    def _cache_post_answer(self, namespace: str, storage_key: str, response: Any) -> Dict[str, str]:
        """Cache a ``POST /translate`` answer, and return every language it holds.

        The default namespace keeps every language. Another namespace keeps only the
        languages its bucket already loaded (the caller adds its own, see :meth:`_resolve`):
        holding all 48 languages of every user-generated string is what made a process grow.
        """
        if not self._uses_buckets(namespace):
            return self._cache_translation(namespace, storage_key, response)
        translation = _known_languages_only(response.get("data", {}).get("translation") if isinstance(response, dict) else None)
        with self._lock:
            bucket = self._buckets.get(namespace)
            if bucket is not None:
                for lang in bucket.loaded:
                    text = translation.get(lang)
                    if text:
                        bucket.translations.setdefault(lang, {})[storage_key] = text
        return translation

    def _cache_translation(self, namespace: str, storage_key: str, response: Any) -> Dict[str, str]:
        """Merge the languages of a translate answer into the store, and return them."""
        translation = _known_languages_only(response.get("data", {}).get("translation") if isinstance(response, dict) else None)
        with self._lock:
            bucket = self._translations.setdefault(namespace, {})
            for lang, text in translation.items():
                bucket.setdefault(lang, {})[storage_key] = text
        return translation

    # -- bulk fetch --------------------------------------------------------------------

    def _schedule_refetch(self) -> None:
        """Refetch the namespaces that missed, on a daemon thread, once the queue drained.

        The answer of ``POST /translate`` already fills the store; the refetch brings the
        cells the AI filled later and the edits made on the dashboard in the meantime. Only
        the default namespace (and, with custom handlers, every namespace) is refetched: a
        lazily loaded namespace is refreshed by :meth:`load_namespace` instead.
        """
        with self._lock:
            if self._refetch_thread is not None and self._refetch_thread.is_alive():
                return
            self._refetch_thread = threading.Thread(target=self._drain_refetch, name="i18n-keyless-refetch", daemon=True)
            self._refetch_thread.start()

    def _drain_refetch(self) -> None:
        while True:
            with self._lock:
                if not self._namespaces_to_fetch or self._config is None:
                    return
                namespaces = list(self._namespaces_to_fetch)
                self._namespaces_to_fetch.clear()
            for namespace in namespaces:
                self._refetch(namespace)

    def _refetch(self, namespace: str) -> Optional[Dict[str, Any]]:
        """``GET /translate/`` for one namespace, every language at once, merged into the store."""
        config = self._require_config()
        assert self.api is not None
        etag_key = etag_cache_key(config.api_key, "all", namespace)
        etag = self._etags.get(etag_key)
        if config.get_all_translations_for_all_languages:
            response = config.get_all_translations_for_all_languages()
        else:
            response = self.api.fetch_dictionary(None, namespace, etag, last_refresh="")
        if response.get("notModified"):
            # Nothing changed server-side: keep the in-memory dictionaries as they are.
            return None
        if not response.get("ok"):
            log.error("i18n-keyless: fetch all translations error: %s", response.get("error"))
            return None
        if response.get("etag"):
            self._etags[etag_key] = response["etag"]
        if response.get("message"):
            log.warning("i18n-keyless: %s", response["message"])
        translations = response.get("data", {}).get("translations") or {}
        with self._lock:
            bucket = self._translations.setdefault(namespace, {})
            for lang, dictionary in translations.items():
                if lang in AVAILABLE_LANGS and isinstance(dictionary, dict):
                    # Merge rather than assign: new values win, keys are never removed.
                    bucket.setdefault(lang, {}).update(dictionary)
        return response

    def wait_idle(self, timeout: Optional[float] = None) -> None:
        """Block until the background refetch, if any, has finished. For tests and scripts."""
        thread = self._refetch_thread
        if thread is not None:
            thread.join(timeout)

    # -- usage analytics ---------------------------------------------------------------

    def _record_usage(self, namespace: str, storage_key: str) -> None:
        """Record the use of a key today, once per key per UTC day."""
        today = _today()
        with self._lock:
            if today != self._usage_day:
                self._usage_recorded_today.clear()
                self._usage_day = today
            usage_id = f"{namespace}\0{storage_key}"
            if usage_id in self._usage_recorded_today:
                return
            self._usage_recorded_today.add(usage_id)
            self._usage.setdefault(namespace, {})[storage_key] = today
            self._schedule_usage_flush()

    def _schedule_usage_flush(self) -> None:
        """One POST per window, not one per newly-seen key.

        A server rendering a page with hundreds of keys would otherwise POST the usage map
        once per key, which is what rate limits the process. The timer is a daemon
        thread: analytics never keep a script or a serverless function alive.
        """
        if self._usage_timer is not None:
            return
        config = self._require_config()
        self._usage_timer = threading.Timer(config.usage_flush_ms / 1000, self._usage_tick)
        self._usage_timer.daemon = True
        self._usage_timer.start()

    def _usage_tick(self) -> None:
        with self._lock:
            self._usage_timer = None
        self.flush_usage()

    def flush_usage(self) -> Optional[Dict[str, Any]]:
        """Send the pending usage now, ahead of the debounce. Call it before a script exits.

        Only the delta travels: the pending map is taken and replaced by an empty one, so a
        key recorded while the POST is in flight waits for the next one. On failure (an
        exception or ``ok: false``) the taken entries go back into the pending map, without
        overwriting a newer date. Returns the API answer, or ``None`` when nothing was sent.
        """
        with self._lock:
            if self._usage_timer is not None:
                self._usage_timer.cancel()
                self._usage_timer = None
            config = self._config
            api = self.api
            if config is None or api is None or not self._usage:
                return None
            if not config.send_translations_usage and not config.api_key:
                return None
            usage = self._usage
            self._usage = {}
        sent = False
        response: Any = None
        try:
            if config.send_translations_usage:
                response = config.send_translations_usage(copy.deepcopy(usage.get(DEFAULT_NAMESPACE, {})))
            else:
                response = api.send_usage(config.primary, usage)
            if isinstance(response, dict) and response.get("message"):
                log.warning("i18n-keyless: %s", response["message"])
            if isinstance(response, dict) and not response.get("ok"):
                log.error("i18n-keyless: send translations usage error: %s", response.get("error"))
            sent = isinstance(response, dict) and bool(response.get("ok"))
        except Exception as error:  # noqa: BLE001 (analytics never fail the caller)
            log.error("i18n-keyless: send translations usage error: %s", error)
            response = None
        finally:
            if not sent:
                self._restore_pending_usage(usage)
        return dict(response) if isinstance(response, dict) else None

    def _restore_pending_usage(self, failed: Mapping[str, Mapping[str, str]]) -> None:
        """Put the entries of a failed flush back, keeping a newer date recorded since."""
        with self._lock:
            for namespace, bucket in failed.items():
                pending = self._usage.setdefault(namespace, {})
                for storage_key, date in bucket.items():
                    if not pending.get(storage_key) or pending[storage_key] < date:
                        pending[storage_key] = date

    def pending_usage(self) -> Dict[str, Dict[str, str]]:
        """A copy of the usage map not yet confirmed by the API. For tests."""
        with self._lock:
            return copy.deepcopy(self._usage)

    def pending_namespaces(self) -> Dict[str, bool]:
        """The namespaces recorded for the next refetch, with their ``unpersisted`` flag."""
        with self._lock:
            return dict(self._namespaces_to_fetch)

    def translations(self, lang: str, namespace: str = DEFAULT_NAMESPACE) -> Dict[str, str]:
        """A copy of the dictionary held for one (namespace, language). For tests and debugging."""
        with self._lock:
            held = dict(self._translations.get(namespace, {}).get(lang, {}))
            bucket = self._buckets.get(namespace)
            if bucket is not None:
                held.update(bucket.translations.get(lang, {}))
            return held
