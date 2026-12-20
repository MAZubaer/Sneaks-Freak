<?php

declare(strict_types=1);

namespace SneaksFreak;

use InvalidArgumentException;
use PDO;
use PDOException;
use RuntimeException;
use SensitiveParameter;

final class Database
{
    private const REDACTED = '[hidden]';

    /**
     * Opens a new (non-persistent) PDO connection from a postgres:// URL.
     * Uses DATABASE_URL when no URL is given.
     *
     * Connection errors are rethrown with the host, user, password and
     * database name hidden, so they are safe to log or print.
     */
    public static function connect(#[SensitiveParameter] ?string $url = null): PDO
    {
        $url ??= Config::get('DATABASE_URL');
        if ($url === null || $url === '') {
            throw new RuntimeException('DATABASE_URL is not set.');
        }

        [$dsn, $user, $password] = self::dsnFromUrl($url);

        try {
            return new PDO($dsn, $user, $password, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
                PDO::ATTR_PERSISTENT => false,
            ]);
        } catch (PDOException $e) {
            // Drop the original exception: its trace holds the DSN.
            throw new RuntimeException('Could not connect to the database: ' . self::redact($e->getMessage(), $url));
        }
    }

    /**
     * Turns postgres://user:pass@host:port/db?sslmode=... into a PDO DSN.
     *
     * @return array{0: string, 1: string, 2: string} DSN, username, password
     */
    public static function dsnFromUrl(#[SensitiveParameter] string $url): array
    {
        $parts = self::parse($url);
        parse_str($parts['query'], $query);

        // SSL is always required. Stricter modes from the URL are kept.
        $sslmode = $query['sslmode'] ?? '';
        if (!in_array($sslmode, ['require', 'verify-ca', 'verify-full'], true)) {
            $sslmode = 'require';
        }

        $settings = [
            'host' => $parts['host'],
            'port' => (string) $parts['port'],
            'dbname' => $parts['dbname'],
            'sslmode' => $sslmode,
        ];

        // Neon identifies the database by SNI, which older libpq builds
        // (such as XAMPP's 11.4) do not send. Passing the endpoint id as an
        // option works with every libpq version. channel_binding is left out
        // because libpq 11 does not know it.
        $options = isset($query['options']) && is_string($query['options']) ? $query['options'] : null;
        if ($options === null && str_ends_with($parts['host'], '.neon.tech')) {
            $options = 'endpoint=' . self::neonEndpoint($parts['host']);
        }
        if ($options !== null) {
            $settings['options'] = $options;
        }

        $dsn = 'pgsql:' . implode(';', array_map(
            static fn (string $key, string $value): string => $key . "='" . addcslashes($value, "'\\") . "'",
            array_keys($settings),
            $settings,
        ));

        return [$dsn, $parts['user'], $parts['password']];
    }

    /**
     * True when both URLs point at the same database (same host, port and
     * database name), whatever the user, password or options.
     */
    public static function sameDatabase(#[SensitiveParameter] string $a, #[SensitiveParameter] string $b): bool
    {
        $pa = self::parse($a);
        $pb = self::parse($b);
        $host = static fn (string $h): string => str_ends_with($h, '.neon.tech')
            ? self::neonEndpoint($h) . substr($h, strpos($h, '.') ?: 0)
            : $h;

        return $host($pa['host']) === $host($pb['host'])
            && $pa['port'] === $pb['port']
            && $pa['dbname'] === $pb['dbname'];
    }

    /**
     * Replaces every part of the configured database URLs (and of $extraUrl)
     * that could identify the database: host, endpoint id, user, password
     * and database name.
     */
    public static function redact(string $text, #[SensitiveParameter] ?string $extraUrl = null): string
    {
        $secrets = [];
        foreach ([Config::get('DATABASE_URL'), Config::get('TEST_DATABASE_URL'), $extraUrl] as $url) {
            if ($url === null || $url === '') {
                continue;
            }
            $secrets[] = $url;
            $raw = parse_url($url);
            if (!is_array($raw)) {
                continue;
            }
            foreach (['host', 'user', 'pass'] as $key) {
                if (isset($raw[$key]) && $raw[$key] !== '') {
                    $secrets[] = $raw[$key];
                    $secrets[] = rawurldecode($raw[$key]);
                }
            }
            if (isset($raw['host'])) {
                $label = explode('.', $raw['host'])[0];
                $secrets[] = $label;
                $secrets[] = self::neonEndpoint($raw['host']);
                $secrets[] = (string) preg_replace('/-pooler\./', '.', $raw['host'], 1);
            }
            $dbname = rawurldecode(ltrim($raw['path'] ?? '', '/'));
            if ($dbname !== '') {
                $secrets[] = $dbname;
            }
        }

        // Longest first, so a whole URL is replaced before its parts.
        $secrets = array_values(array_unique(array_filter($secrets, static fn (string $s): bool => strlen($s) >= 3)));
        usort($secrets, static fn (string $x, string $y): int => strlen($y) <=> strlen($x));

        return $secrets === [] ? $text : str_ireplace($secrets, self::REDACTED, $text);
    }

    /**
     * @return array{host: string, port: int, user: string, password: string, dbname: string, query: string}
     */
    private static function parse(#[SensitiveParameter] string $url): array
    {
        $parts = parse_url($url);
        $scheme = is_array($parts) ? ($parts['scheme'] ?? '') : '';
        if (!is_array($parts) || !in_array($scheme, ['postgres', 'postgresql'], true) || empty($parts['host'])) {
            throw new InvalidArgumentException('The database URL is not a valid postgres:// URL.');
        }

        return [
            'host' => strtolower($parts['host']),
            'port' => (int) ($parts['port'] ?? 5432),
            'user' => rawurldecode($parts['user'] ?? ''),
            'password' => rawurldecode($parts['pass'] ?? ''),
            'dbname' => rawurldecode(ltrim($parts['path'] ?? '', '/')),
            'query' => $parts['query'] ?? '',
        ];
    }

    private static function neonEndpoint(string $host): string
    {
        return (string) preg_replace('/-pooler$/', '', explode('.', $host)[0]);
    }
}
