<?php

declare(strict_types=1);

// Browser tests only: prepares and reads the TEST database. Prints JSON.
// There is deliberately no reset endpoint in the API.
//
// Usage: php db.php schema           apply db/schema.sql
//        php db.php reset [stock]    delete all orders, product 1 with this stock (default 50)
//        php db.php stock <n>        set the stock of product 1
//        php db.php state            {"orders": n, "stock": n, "orderIds": [...]}

require __DIR__ . '/../test-database.php';

use SneaksFreak\Database;

$command = $argv[1] ?? '';

if ($command === 'schema') {
    sneaks_apply_test_schema();
    echo json_encode(['ok' => true]), PHP_EOL;
    exit(0);
}

try {
    $db = Database::connect(sneaks_test_database_url());

    switch ($command) {
        case 'reset':
            $stock = (int) ($argv[2] ?? 50);
            $db->beginTransaction();
            $db->exec('DELETE FROM orders');
            $db->exec('DELETE FROM products WHERE id <> 1');
            $db->prepare(
                "INSERT INTO products (id, name, price, stock) VALUES (1, 'Cholo Sneakers', 1850, :stock)
                 ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, price = EXCLUDED.price, stock = EXCLUDED.stock"
            )->execute(['stock' => $stock]);
            $db->commit();
            break;
        case 'stock':
            $db->prepare('UPDATE products SET stock = :stock WHERE id = 1')->execute(['stock' => (int) ($argv[2] ?? 0)]);
            break;
        case 'state':
            break;
        default:
            sneaks_tests_stop('Usage: php db.php schema | reset [stock] | stock <n> | state');
    }

    $state = $db->query(
        'SELECT (SELECT count(*) FROM orders) AS orders,
                (SELECT stock FROM products WHERE id = 1) AS stock'
    )->fetch();
    $ids = $db->query('SELECT id FROM orders ORDER BY created_at, id')->fetchAll(PDO::FETCH_COLUMN);

    echo json_encode([
        'orders' => (int) $state['orders'],
        'stock' => $state['stock'] === null ? null : (int) $state['stock'],
        'orderIds' => array_map('strval', $ids),
    ]), PHP_EOL;
} catch (Throwable $e) {
    sneaks_tests_stop('Test database error: ' . Database::redact($e->getMessage()));
}
