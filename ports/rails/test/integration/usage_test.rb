# frozen_string_literal: true

require "test_helper"
require "minitest/mock"

class UsageTest < I18nKeylessTest::Case
  def test_usage_is_recorded_in_every_locale_and_posted_at_most_every_ten_seconds
    stub_dictionary("en", { "Bonjour" => "Hello" })
    stub_usage
    with_locale(:fr) { I18n.t("Bonjour") }
    I18n.t("Bonjour")
    I18n.t("8 heures", context: "durée")
    I18n.t("Payer", namespace: "checkout") rescue nil
    assert_equal({ "default" => { "Bonjour" => today, "8 heures__durée" => today }, "checkout" => { "Payer" => today } },
                 I18nKeyless.translator.pending_usage)
    stub_dictionary("en", {}, namespace: "checkout")
    stub_translate
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 1)
    body = posted_bodies("/translate/last-used-translations").first
    assert_equal "fr", body["primaryLanguage"]
    assert_equal({ "default" => { "Bonjour" => today, "8 heures__durée" => today }, "checkout" => { "Payer" => today } },
                 body["translationsUsageByNamespace"])
    assert_empty I18nKeyless.translator.pending_usage
    # same day, same keys: nothing changed, nothing sent
    I18n.t("Bonjour")
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 1)
    # a new key is pending, but the 10 s slot is taken: it waits in the cache
    I18n.t("Autre")
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 1)
    assert_equal({ "default" => { "Autre" => today } }, I18nKeyless.translator.store.pending_usage)
    # the slot frees up: only the new key leaves (the delta), not the whole history
    cache.delete("#{I18nKeyless.translator.store.usage_key}:lock")
    I18n.t("Bonjour")
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 2)
    assert_equal({ "default" => { "Autre" => today } },
                 posted_bodies("/translate/last-used-translations").last["translationsUsageByNamespace"])
    assert_empty I18nKeyless.translator.store.pending_usage
  end

  def test_a_failed_usage_post_resends_its_entries
    stub_dictionary("en", { "Bonjour" => "Hello", "Merci" => "Thanks" })
    stub_request(:post, "#{I18nKeylessTest::API}/translate/last-used-translations")
      .to_return({ status: [500, "Internal Server Error"] }, { status: [500, "Internal Server Error"] },
                 { status: [500, "Internal Server Error"] },
                 { status: 200, body: { ok: true, error: "", message: "" }.to_json, headers: { "Content-Type" => "application/json" } })
    I18n.t("Bonjour")
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 3)
    assert_equal({ "default" => { "Bonjour" => today } }, I18nKeyless.translator.store.pending_usage)
    assert_includes log.string, "send translations usage error: Internal Server Error"
    # Bonjour is not recorded again today, but the failed entry is resent with the new key
    cache.delete("#{I18nKeyless.translator.store.usage_key}:lock")
    I18n.t("Bonjour")
    I18n.t("Merci")
    flush
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 4)
    assert_equal({ "default" => { "Bonjour" => today, "Merci" => today } },
                 posted_bodies("/translate/last-used-translations").last["translationsUsageByNamespace"])
    assert_empty I18nKeyless.translator.store.pending_usage
  end

  def test_an_ok_false_usage_answer_keeps_the_entries_pending
    stub_dictionary("en", { "Bonjour" => "Hello" })
    stub_request(:post, "#{I18nKeylessTest::API}/translate/last-used-translations")
      .to_return(status: 200, body: { ok: false, error: "quota exceeded" }.to_json, headers: { "Content-Type" => "application/json" })
    I18n.t("Bonjour")
    flush
    assert_equal({ "default" => { "Bonjour" => today } }, I18nKeyless.translator.store.pending_usage)
  end

  def test_a_key_is_recorded_again_the_next_utc_day
    stub_dictionary("en", { "Bonjour" => "Hello" })
    stub_usage
    lock = "#{I18nKeyless.translator.store.usage_key}:lock"
    Time.stub(:now, Time.utc(2026, 3, 1, 23, 59)) do
      I18n.t("Bonjour")
      flush
      cache.delete(lock)
      I18n.t("Bonjour")
      flush
    end
    assert_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations", times: 1)
    Time.stub(:now, Time.utc(2026, 3, 2, 0, 1)) do
      cache.delete(lock)
      I18n.t("Bonjour")
      flush
    end
    bodies = posted_bodies("/translate/last-used-translations").map { |b| b["translationsUsageByNamespace"] }
    assert_equal [{ "default" => { "Bonjour" => "2026-03-01" } }, { "default" => { "Bonjour" => "2026-03-02" } }], bodies
  end

  def test_usage_disabled
    configure(usage: false)
    stub_dictionary("en", { "Bonjour" => "Hello" })
    assert_equal "Hello", I18n.t("Bonjour")
    assert_empty I18nKeyless.translator.pending_usage
    flush
    assert_not_requested(:post, "#{I18nKeylessTest::API}/translate/last-used-translations")
    refute I18nKeyless.translator.usage_enabled?
  end

  def test_usage_survives_a_broken_store
    stub_dictionary("en", { "Bonjour" => "Hello" })
    I18n.t("Bonjour")
    store = I18nKeyless.translator.store
    def store.record_usage(_recorded)
      raise "cache down"
    end
    flush
    refute_includes log.string, "flush error"
  end
end
