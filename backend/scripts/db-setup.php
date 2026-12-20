<?php

declare(strict_types=1);

// Creates the tables and seeds the product. Safe to run again:
// it never adds a second product or resets existing stock.

require __DIR__ . '/../vendor/autoload.php';

use SneaksFreak\Database;

$root = dirname(__DIR__, 2);
$pdo = null;

try {
    $pdo = Database::connect();
    $pdo->beginTransaction();

    foreach (['schema.sql', 'seed.sql'] as $file) {
        $sql = file_get_contents($root . '/db/' . $file);
        if ($sql === false) {
            throw new RuntimeException("Cannot read db/{$file}.");
        }
        $pdo->exec($sql);
        echo "Ran db/{$file}" . PHP_EOL;
    }

    $pdo->commit();
    echo 'Database is ready.' . PHP_EOL;
} catch (Throwable $e) {
    if ($pdo !== null && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    fwrite(STDERR, 'Database setup failed: ' . $e->getMessage() . PHP_EOL);
    exit(1);
}
