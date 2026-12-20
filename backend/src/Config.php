<?php

declare(strict_types=1);

namespace SneaksFreak;

/**
 * Reads settings from real environment variables first, then from
 * .env.local in the project root (development only).
 */
final class Config
{
    /** @var array<string, string>|null */
    private static ?array $fileValues = null;

    public static function get(string $name, ?string $default = null): ?string
    {
        // Real server variables take priority over the file.
        $value = getenv($name);
        if (is_string($value) && $value !== '') {
            return $value;
        }
        foreach ([$_ENV, $_SERVER] as $source) {
            if (isset($source[$name]) && is_string($source[$name]) && $source[$name] !== '') {
                return $source[$name];
            }
        }

        $fromFile = self::fileValues()[$name] ?? '';

        return $fromFile !== '' ? $fromFile : $default;
    }

    /** @return array<string, string> */
    private static function fileValues(): array
    {
        if (self::$fileValues !== null) {
            return self::$fileValues;
        }

        self::$fileValues = [];
        $path = dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . '.env.local';
        if (!is_file($path) || !is_readable($path)) {
            return self::$fileValues;
        }

        $lines = file($path, FILE_IGNORE_NEW_LINES) ?: [];
        foreach ($lines as $i => $line) {
            if ($i === 0) {
                $line = preg_replace('/^\xEF\xBB\xBF/', '', $line) ?? $line; // strip UTF-8 BOM
            }
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) {
                continue;
            }
            if (str_starts_with($line, 'export ')) {
                $line = ltrim(substr($line, 7));
            }
            $eq = strpos($line, '=');
            if ($eq === false) {
                continue;
            }
            $key = trim(substr($line, 0, $eq));
            $value = trim(substr($line, $eq + 1));
            $len = strlen($value);
            if ($len >= 2 && ($value[0] === '"' || $value[0] === "'") && $value[$len - 1] === $value[0]) {
                $value = substr($value, 1, -1);
            }
            if ($key !== '') {
                self::$fileValues[$key] = $value;
            }
        }

        return self::$fileValues;
    }
}
