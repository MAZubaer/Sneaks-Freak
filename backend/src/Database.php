<?php

declare(strict_types=1);

namespace SneaksFreak;

use InvalidArgumentException;
use PDO;
use RuntimeException;

final class Database
{
    /**
     * Opens a new (non-persistent) PDO connection from a postgres:// URL.
     * Uses DATABASE_URL when no URL is given.
     */
    public static function connect(?string $url = null): PDO
    {
        $url ??= Config::get('DATABASE_URL');
        if ($url === null || $url === '') {
            throw new RuntimeException('DATABASE_URL is not set.');
        }

        [$dsn, $user, $password] = self::dsnFromUrl($url);

        return new PDO($dsn, $user, $password, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            PDO::ATTR_PERSISTENT => false,
        ]);
    }

    /**
     * Turns postgres://user:pass@host:port/db?sslmode=... into a PDO DSN.
     *
     * @return array{0: string, 1: string, 2: string} DSN, username, password
     */
    public static function dsnFromUrl(string $url): array
    {
        $parts = parse_url($url);
        $scheme = is_array($parts) ? ($parts['scheme'] ?? '') : '';
        if (!is_array($parts) || !in_array($scheme, ['postgres', 'postgresql'], true) || empty($parts['host'])) {
            throw new InvalidArgumentException('The database URL is not a valid postgres:// URL.');
        }

        $host = $parts['host'];
        $user = rawurldecode($parts['user'] ?? '');
        $password = rawurldecode($parts['pass'] ?? '');
        $dbname = rawurldecode(ltrim($parts['path'] ?? '', '/'));
        parse_str($parts['query'] ?? '', $query);

        // SSL is always required. Stricter modes from the URL are kept.
        $sslmode = $query['sslmode'] ?? '';
        if (!in_array($sslmode, ['require', 'verify-ca', 'verify-full'], true)) {
            $sslmode = 'require';
        }

        $settings = [
            'host' => $host,
            'port' => (string) ($parts['port'] ?? 5432),
            'dbname' => $dbname,
            'sslmode' => $sslmode,
        ];

        // Neon identifies the database by SNI, which older libpq builds
        // (such as XAMPP's) do not send. Passing the endpoint id as an
        // option works with every libpq version.
        $options = isset($query['options']) && is_string($query['options']) ? $query['options'] : null;
        if ($options === null && str_ends_with($host, '.neon.tech')) {
            $endpoint = preg_replace('/-pooler$/', '', explode('.', $host)[0]);
            $options = 'endpoint=' . $endpoint;
        }
        if ($options !== null) {
            $settings['options'] = $options;
        }

        $dsn = 'pgsql:' . implode(';', array_map(
            static fn (string $key, string $value): string => $key . "='" . addcslashes($value, "'\\") . "'",
            array_keys($settings),
            $settings,
        ));

        return [$dsn, $user, $password];
    }
}
