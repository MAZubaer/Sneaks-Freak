<?php

declare(strict_types=1);

// Runs before any test. Tests use TEST_DATABASE_URL only, and refuse to run
// if it is missing or points to the same database as DATABASE_URL.
// Messages never include any part of either URL.

require __DIR__ . '/../vendor/autoload.php';

use SneaksFreak\Config;
use SneaksFreak\Database;

$stop = static function (string $message): never {
    fwrite(STDERR, PHP_EOL . 'Tests stopped: ' . $message . PHP_EOL);
    exit(1);
};

$testUrl = Config::get('TEST_DATABASE_URL');
if ($testUrl === null) {
    $stop('TEST_DATABASE_URL is not set. Add it to .env in the project root or to the environment.');
}

$mainUrl = Config::get('DATABASE_URL');
try {
    $same = $mainUrl !== null && Database::sameDatabase($testUrl, $mainUrl);
} catch (InvalidArgumentException) {
    $stop('TEST_DATABASE_URL or DATABASE_URL is not a valid postgres:// URL.');
}
if ($same) {
    $stop('TEST_DATABASE_URL points to the same database as DATABASE_URL. Use a separate test database.');
}
unset($mainUrl);

// Apply the schema to the test database.
try {
    $sql = file_get_contents(dirname(__DIR__, 2) . '/db/schema.sql');
    if ($sql === false) {
        throw new RuntimeException('Cannot read db/schema.sql.');
    }
    Database::connect($testUrl)->exec($sql);
} catch (Throwable $e) {
    $stop('Could not apply db/schema.sql to the test database: ' . Database::redact($e->getMessage()));
}
unset($testUrl);
