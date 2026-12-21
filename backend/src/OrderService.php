<?php

declare(strict_types=1);

namespace SneaksFreak;

use PDO;
use Throwable;

/**
 * The order transaction (PLAN.md section 6) and the read-only lookups.
 *
 * @phpstan-import-type OrderInput from OrderValidator
 * @phpstan-type Result array{status: int, body: array<string, mixed>}
 */
final class OrderService
{
    /** Product shown in the demo stats; the shop sells a single product. */
    public const DEMO_PRODUCT_ID = 1;

    /** At most this many new orders per IP address... */
    public const RATE_LIMIT_ORDERS = 20;
    /** ...in this window (a Postgres interval). */
    public const RATE_LIMIT_WINDOW = '10 minutes';

    public function __construct(private readonly PDO $pdo)
    {
    }

    /**
     * @param OrderInput $order
     * @param string $clientIp the customer's IP address, for the rate limit
     * @return Result
     */
    public function placeOrder(string $key, array $order, string $clientIp): array
    {
        // Step 1: the phone is already normalised by OrderValidator.
        $hash = OrderValidator::requestHash($order);

        $this->pdo->beginTransaction();
        try {
            // Step 2: one request at a time per phone + product.
            $lock = $this->pdo->prepare('SELECT pg_advisory_xact_lock(hashtextextended(:lock_name, 0))');
            $lock->execute(['lock_name' => 'order:' . $order['phone'] . ':' . $order['productId']]);

            // Step 3: the key was already used.
            $existing = $this->findOrderByKey($key);
            if ($existing !== null) {
                $this->pdo->commit();

                return self::existingOrderResult($existing, $hash);
            }

            // Step 4: same phone and product in the last 5 minutes.
            if (!$order['confirmDuplicate'] && $this->hasRecentOrder($order['phone'], $order['productId'])) {
                $this->pdo->rollBack();

                return self::error(409, 'POSSIBLE_DUPLICATE', 'You ordered this with the same phone number a few minutes ago. Order again?');
            }

            // Step 5: insert with the database price.
            $insert = $this->pdo->prepare(
                'INSERT INTO orders (idempotency_key, request_hash, product_id,
                                     quantity, customer_name, phone, total)
                 SELECT :key, :hash, p.id, :qty::int, :name, :phone, p.price * :qty::int
                 FROM products p WHERE p.id = :product_id
                 ON CONFLICT (idempotency_key) DO NOTHING
                 RETURNING id, total'
            );
            $insert->execute([
                'key' => $key,
                'hash' => $hash,
                'qty' => $order['quantity'],
                'name' => $order['name'],
                'phone' => $order['phone'],
                'product_id' => $order['productId'],
            ]);
            $inserted = $insert->fetch();

            // Step 6: no row came back.
            if ($inserted === false) {
                $existing = $this->findOrderByKey($key);
                $this->pdo->rollBack();

                return $existing !== null
                    ? self::existingOrderResult($existing, $hash)
                    : self::error(404, 'PRODUCT_NOT_FOUND', 'This product does not exist.');
            }
            $orderId = (string) $inserted['id'];

            // Step 6: the price is not what the customer saw.
            if ((int) $inserted['total'] !== $order['total']) {
                $this->pdo->rollBack();

                return self::error(409, 'PRICE_CHANGED', 'The price has changed. Please check the new total.');
            }

            // Step 7: at most 20 new orders per IP address in 10 minutes.
            if (!$this->recordForRateLimit($clientIp)) {
                $this->pdo->rollBack();

                return self::error(429, 'RATE_LIMITED', 'Too many orders from your network. Please try again in a few minutes.');
            }

            // Step 8: reduce the stock.
            $stock = $this->pdo->prepare(
                'UPDATE products SET stock = stock - :qty
                 WHERE id = :product_id AND stock >= :qty'
            );
            $stock->execute(['qty' => $order['quantity'], 'product_id' => $order['productId']]);
            if ($stock->rowCount() === 0) {
                $this->pdo->rollBack();

                return self::error(409, 'OUT_OF_STOCK', 'Sorry, there are not enough pairs left for this order.');
            }

            // Step 9.
            $this->pdo->commit();

            return ['status' => 201, 'body' => ['orderId' => $orderId]];
        } catch (Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /** @return array{id: int, name: string, price: int, stock: int}|null */
    public function getProduct(int $id): ?array
    {
        $stmt = $this->pdo->prepare('SELECT id, name, price, stock FROM products WHERE id = :id');
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch();
        if ($row === false) {
            return null;
        }

        return [
            'id' => (int) $row['id'],
            'name' => (string) $row['name'],
            'price' => (int) $row['price'],
            'stock' => (int) $row['stock'],
        ];
    }

    public function findOrderIdByKey(string $key): ?string
    {
        return $this->findOrderByKey($key)['id'] ?? null;
    }

    /** @return array{orderId: string, productName: string, quantity: int, total: int, createdAt: string}|null */
    public function getOrder(string $id): ?array
    {
        $stmt = $this->pdo->prepare(
            "SELECT o.id, p.name AS product_name, o.quantity, o.total,
                    to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS created_at
             FROM orders o JOIN products p ON p.id = o.product_id
             WHERE o.id = :id"
        );
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch();
        if ($row === false) {
            return null;
        }

        return [
            'orderId' => (string) $row['id'],
            'productName' => (string) $row['product_name'],
            'quantity' => (int) $row['quantity'],
            'total' => (int) $row['total'],
            'createdAt' => (string) $row['created_at'],
        ];
    }

    /** @return array{orderCount: int, stock: int|null} */
    public function demoStats(): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT (SELECT count(*) FROM orders) AS order_count,
                    (SELECT stock FROM products WHERE id = :product_id) AS stock'
        );
        $stmt->execute(['product_id' => self::DEMO_PRODUCT_ID]);
        $row = $stmt->fetch();

        return [
            'orderCount' => (int) $row['order_count'],
            'stock' => $row['stock'] === null ? null : (int) $row['stock'],
        ];
    }

    /** @return array{id: string, request_hash: string}|null */
    private function findOrderByKey(string $key): ?array
    {
        $stmt = $this->pdo->prepare('SELECT id, request_hash FROM orders WHERE idempotency_key = :key');
        $stmt->execute(['key' => $key]);
        $row = $stmt->fetch();

        return $row === false ? null : ['id' => (string) $row['id'], 'request_hash' => (string) $row['request_hash']];
    }

    /**
     * Counts this address's new orders in the window and, if it is under the
     * limit, records this one. The lock makes parallel requests from one
     * address count one at a time. False means the limit is reached.
     */
    private function recordForRateLimit(string $ip): bool
    {
        $lock = $this->pdo->prepare('SELECT pg_advisory_xact_lock(hashtextextended(:lock_name, 0))');
        $lock->execute(['lock_name' => 'ip:' . $ip]);

        $window = "now() - interval '" . self::RATE_LIMIT_WINDOW . "'";
        $this->pdo->prepare("DELETE FROM order_rate_limits WHERE ip = :ip AND created_at <= {$window}")
            ->execute(['ip' => $ip]);

        $count = $this->pdo->prepare('SELECT count(*) FROM order_rate_limits WHERE ip = :ip');
        $count->execute(['ip' => $ip]);
        if ((int) $count->fetchColumn() >= self::RATE_LIMIT_ORDERS) {
            return false;
        }

        $this->pdo->prepare('INSERT INTO order_rate_limits (ip) VALUES (:ip)')->execute(['ip' => $ip]);

        return true;
    }

    private function hasRecentOrder(string $phone, int $productId): bool
    {
        $stmt = $this->pdo->prepare(
            "SELECT 1 FROM orders
             WHERE phone = :phone AND product_id = :product_id
               AND created_at > now() - interval '5 minutes'
             LIMIT 1"
        );
        $stmt->execute(['phone' => $phone, 'product_id' => $productId]);

        return $stmt->fetchColumn() !== false;
    }

    /**
     * @param array{id: string, request_hash: string} $existing
     * @return Result
     */
    private static function existingOrderResult(array $existing, string $hash): array
    {
        if (hash_equals($existing['request_hash'], $hash)) {
            return ['status' => 200, 'body' => ['orderId' => $existing['id']]];
        }

        $result = self::error(409, 'KEY_REUSED', 'This order attempt was already used with different details.');
        $result['body']['error']['orderId'] = $existing['id'];

        return $result;
    }

    /** @return Result */
    private static function error(int $status, string $code, string $message): array
    {
        return ['status' => $status, 'body' => ['error' => ['code' => $code, 'message' => $message]]];
    }
}
