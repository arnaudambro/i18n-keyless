<?php

namespace I18nKeyless\Laravel;

/**
 * One source string that had no translation, with the languages it was
 * requested in. Grouped once per (namespace, key, context) during a request,
 * then sent to POST /translate once per language (`perLanguage`): the API
 * answers as soon as the `priorityLanguage` cell is written and may leave the
 * others empty, so a language never relies on an answer asked for another.
 */
final class Miss
{
    /**
     * @param  list<string>  $langs  i18n-keyless codes the string was requested in
     */
    public function __construct(
        public readonly string $key,
        public readonly ?string $context,
        public readonly string $namespace,
        public array $langs = [],
    ) {
    }

    /** The lookup key, stored exactly like the SDKs: "key__context". */
    public function lookupKey(): string
    {
        return self::lookupKeyFor($this->key, $this->context);
    }

    public static function lookupKeyFor(string $key, ?string $context): string
    {
        return ($context === null || $context === '') ? $key : "{$key}__{$context}";
    }

    /** Grouping id within a request: one Miss per (namespace, key, context), whatever the languages. */
    public function id(): string
    {
        return $this->namespace.':'.$this->lookupKey();
    }

    /**
     * Id of one POST (and of its cross-process claim): the grouping id plus the
     * languages, so the same key missed in two languages is two POSTs.
     */
    public function requestId(): string
    {
        return $this->id().'@'.implode(',', $this->langs);
    }

    /** The language the reader waits for, sent as `priorityLanguage`: the first one requested. */
    public function priorityLanguage(): ?string
    {
        return $this->langs[0] ?? null;
    }

    /**
     * One Miss per requested language (itself when it has none or one).
     *
     * @return list<self>
     */
    public function perLanguage(): array
    {
        if (count($this->langs) <= 1) {
            return [$this];
        }

        return array_map(fn (string $lang) => new self($this->key, $this->context, $this->namespace, [$lang]), array_values($this->langs));
    }

    public function addLang(string $lang): void
    {
        if (! in_array($lang, $this->langs, true)) {
            $this->langs[] = $lang;
        }
    }

    /** @return array{key: string, context: ?string, namespace: string, langs: list<string>} */
    public function toArray(): array
    {
        return [
            'key' => $this->key,
            'context' => $this->context,
            'namespace' => $this->namespace,
            'langs' => array_values($this->langs),
        ];
    }

    /** @param  array{key: string, context?: ?string, namespace?: string, langs?: list<string>}  $data */
    public static function fromArray(array $data): self
    {
        return new self(
            $data['key'],
            $data['context'] ?? null,
            $data['namespace'] ?? KeylessTranslator::DEFAULT_NAMESPACE,
            array_values($data['langs'] ?? []),
        );
    }
}
