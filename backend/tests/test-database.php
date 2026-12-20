<?php

declare(strict_types=1);

// Test-only. Shared by PHPUnit and the browser tests: tests use
// TEST_DATABASE_URL only, and refuse to run if it is missing or points to
// the same database as DATABASE_URL. Messages never include any part of
// either URL.

require_once __DIR__ . '/../vendor/autoload.php';

use SneaksFreak\Config;
use SneaksFreak\Database;

function sneaks_tests_stop(string $message): never
{
    fwrite(STDERR, PHP_EOL . 'Tests stopped: ' . $message . PHP_EOL);
    exit(1);
}

function sneaks_test_database_url(): string
{
    $testUrl = Config::get('TEST_DATABASE_URL');
    if ($testUrl === null) {
        sneaks_tests_stop('TEST_DATABASE_URL is not set. Add it to .env in the project root or to the environment.');
    }

    $mainUrl = Config::get('DATABASE_URL');
    try {
        $same = $mainUrl !== null && Database::sameDatabase($testUrl, $mainUrl);
    } catch (InvalidArgumentException) {
        sneaks_tests_stop('TEST_DATABASE_URL or DATABASE_URL is not a valid postgres:// URL.');
    }
    if ($same) {
        sneaks_tests_stop('TEST_DATABASE_URL points to the same database as DATABASE_URL. Use a separate test database.');
    }

    return $testUrl;
}

/** Applies db/schema.sql to the test database. */
function sneaks_apply_test_schema(): void
{
    try {
        $sql = file_get_contents(dirname(__DIR__, 2) . '/db/schema.sql');
        if ($sql === false) {
            throw new RuntimeException('Cannot read db/schema.sql.');
        }
        Database::connect(sneaks_test_database_url())->exec($sql);
    } catch (Throwable $e) {
        sneaks_tests_stop('Could not apply db/schema.sql to the test database: ' . Database::redact($e->getMessage()));
    }
}
