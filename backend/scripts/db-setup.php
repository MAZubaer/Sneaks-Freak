<?php

declare(strict_types=1);

// Creates the tables and seeds the product. Safe to run again:
// it never adds a second product or resets existing stock.
// Reads DATABASE_URL from the environment, or from .env in the project root.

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

    $product = $pdo->query('SELECT count(*) AS products, (SELECT stock FROM products WHERE id = 1) AS stock FROM products')->fetch();
    echo "Products: {$product['products']}, stock of product 1: {$product['stock']}" . PHP_EOL;
    echo 'Database is ready.' . PHP_EOL;
} catch (Throwable $e) {
    if ($pdo !== null && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    fwrite(STDERR, 'Database setup failed: ' . Database::redact($e->getMessage()) . PHP_EOL);
    exit(1);
}
