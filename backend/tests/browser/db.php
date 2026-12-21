<?php

declare(strict_types=1);

// Browser tests only: prepares and reads the TEST database. Prints JSON.
// There is deliberately no reset endpoint in the API.
//
// Usage: php db.php schema           apply db/schema.sql
//        php db.php reset [stock]    delete all orders and rate limit rows; product 1
//                                    at price 1850 with this stock (default 50)
//        php db.php stock <n>        set the stock of product 1
//        php db.php price <n>        set the price of product 1
//        php db.php seed-orders <n>  add n orders of 1 pair from 127.0.0.1, as the API
//                                    would: order rows, rate limit rows, stock - n
//        php db.php state            {"orders": n, "stock": n, "orderIds": [...]}
//        php db.php details          {"orders": [{"id", "quantity", "total"}], "price": n,
//                                     "rateLimitRows": {"<ip>": n}}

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
            $db->exec('DELETE FROM order_rate_limits');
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
        case 'price':
            $db->prepare('UPDATE products SET price = :price WHERE id = 1')->execute(['price' => (int) ($argv[2] ?? 0)]);
            break;
        case 'seed-orders':
            $count = (int) ($argv[2] ?? 0);
            $db->beginTransaction();
            $insert = $db->prepare(
                "INSERT INTO orders (idempotency_key, request_hash, product_id, quantity, customer_name, phone, total)
                 SELECT gen_random_uuid(), 'seeded by a browser test', p.id, 1, 'Earlier Customer', :phone, p.price
                 FROM products p WHERE p.id = 1"
            );
            for ($i = 0; $i < $count; $i++) {
                $insert->execute(['phone' => sprintf('+880181%07d', $i)]);
            }
            $db->prepare("INSERT INTO order_rate_limits (ip) SELECT '127.0.0.1' FROM generate_series(1, :n)")
                ->execute(['n' => $count]);
            $db->prepare('UPDATE products SET stock = stock - :n WHERE id = 1')->execute(['n' => $count]);
            $db->commit();
            break;
        case 'state':
            break;
        case 'details':
            $orders = $db->query('SELECT id, quantity, total FROM orders ORDER BY created_at, id')->fetchAll();
            $rows = $db->query('SELECT ip, count(*) AS n FROM order_rate_limits GROUP BY ip ORDER BY ip')->fetchAll();
            echo json_encode([
                'orders' => array_map(static fn (array $o): array => [
                    'id' => (string) $o['id'],
                    'quantity' => (int) $o['quantity'],
                    'total' => (int) $o['total'],
                ], $orders),
                'price' => (int) $db->query('SELECT price FROM products WHERE id = 1')->fetchColumn(),
                'rateLimitRows' => (object) array_combine(
                    array_map(static fn (array $r): string => (string) $r['ip'], $rows),
                    array_map(static fn (array $r): int => (int) $r['n'], $rows),
                ),
            ]), PHP_EOL;
            exit(0);
        default:
            sneaks_tests_stop('Usage: php db.php schema | reset [stock] | stock <n> | price <n> | seed-orders <n> | state | details');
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
