<?php

declare(strict_types=1);

namespace SneaksFreak\Tests;

use CurlHandle;
use PDO;
use PDOException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use RuntimeException;
use SneaksFreak\Config;
use SneaksFreak\Database;
use Throwable;

/**
 * API tests against real PHP servers and the test database.
 *
 * PHP's built-in server handles one request at a time, so the class starts
 * 20 servers on different ports and sends one request to each at the same
 * moment with curl_multi. The servers are stopped after the class, even when
 * a test fails, and on shutdown as a last resort. One extra server runs with
 * DEMO_MODE=true for the demo stats test; all others have DEMO_MODE=false.
 */
final class OrdersTest extends TestCase
{
    private const SERVER_COUNT = 20;
    /** One extra server, after the 20, with DEMO_MODE=true. */
    private const DEMO_SERVER = self::SERVER_COUNT;
    private const REQUEST_TIMEOUT_SECONDS = 60;
    private const STARTUP_TIMEOUT_SECONDS = 30;
    private const PRODUCT_ID = 1;
    private const PRICE = 1850;
    private const START_STOCK = 50;

    /** @var list<array{process: resource, port: int, log: string}> */
    private static array $servers = [];
    private static ?PDO $db = null;
    private static bool $shutdownRegistered = false;

    public static function setUpBeforeClass(): void
    {
        if (!self::$shutdownRegistered) {
            register_shutdown_function([self::class, 'stopServers']);
            self::$shutdownRegistered = true;
        }
        self::$db = Database::connect(self::testUrl());
        self::startServers();
    }

    public static function tearDownAfterClass(): void
    {
        self::stopServers();
        self::$db = null;
    }

    protected function setUp(): void
    {
        self::resetDatabase(self::START_STOCK);
    }

    // ---------------------------------------------------------------
    // PLAN.md section 8
    // ---------------------------------------------------------------

    /** @return array<string, array{int}> */
    public static function fiveRuns(): array
    {
        return ['run 1' => [1], 'run 2' => [2], 'run 3' => [3], 'run 4' => [4], 'run 5' => [5]];
    }

    #[DataProvider('fiveRuns')]
    public function testTwentyParallelRequestsWithSameKeyCreateOneOrder(int $run): void
    {
        $key = self::uuid();
        $body = self::orderBody(quantity: 2);

        $responses = self::parallelPost(array_fill(0, self::SERVER_COUNT, ['key' => $key, 'body' => $body]));

        self::assertSame(['200' => 19, '201' => 1], self::outcomes($responses), "run $run");
        $ids = array_unique(array_map(static fn (array $r): string => (string) $r['body']['orderId'], $responses));
        self::assertCount(1, $ids, 'Every response returns the same order.');

        self::assertSame(1, self::orderCount());
        self::assertSame(self::START_STOCK - 2, self::stock(), 'Stock reduced once.');
        $order = self::onlyOrder();
        self::assertSame(reset($ids), $order['id']);
        self::assertSame($key, $order['idempotency_key']);
        self::assertSame(2, $order['quantity']);
        self::assertSame(2 * self::PRICE, $order['total']);
    }

    public function testTwentyParallelRequestsWithDifferentKeysSamePhoneCreateOneOrder(): void
    {
        $requests = [];
        for ($i = 0; $i < self::SERVER_COUNT; $i++) {
            $requests[] = ['key' => self::uuid(), 'body' => self::orderBody()];
        }

        $responses = self::parallelPost($requests);

        self::assertSame(['201' => 1, '409 POSSIBLE_DUPLICATE' => 19], self::outcomes($responses));
        self::assertSame(1, self::orderCount());
        self::assertSame(self::START_STOCK - 1, self::stock());

        $winner = array_search(201, array_column($responses, 'status'), true);
        self::assertSame($requests[$winner]['key'], self::onlyOrder()['idempotency_key']);
    }

    public function testSameKeyWithDifferentQuantityIsRejectedAndOriginalUnchanged(): void
    {
        $key = self::uuid();
        $first = self::post($key, self::orderBody(quantity: 1));
        self::assertSame(201, $first['status']);

        $second = self::post($key, self::orderBody(quantity: 3));

        self::assertSame(409, $second['status']);
        self::assertSame('KEY_REUSED', $second['body']['error']['code']);
        self::assertSame($first['body']['orderId'], $second['body']['error']['orderId']);

        self::assertSame(1, self::orderCount());
        $order = self::onlyOrder();
        self::assertSame(1, $order['quantity']);
        self::assertSame(self::PRICE, $order['total']);
        self::assertSame(self::START_STOCK - 1, self::stock());
    }

    public function testTwoCustomersOneItemLeftGivesOneOrder(): void
    {
        self::resetDatabase(1);

        $responses = self::parallelPost([
            ['key' => self::uuid(), 'body' => self::orderBody(name: 'Customer One', phone: '01711111111')],
            ['key' => self::uuid(), 'body' => self::orderBody(name: 'Customer Two', phone: '01822222222')],
        ]);

        self::assertSame(['201' => 1, '409 OUT_OF_STOCK' => 1], self::outcomes($responses));
        self::assertSame(1, self::orderCount());
        self::assertSame(0, self::stock());
    }

    public function testOutOfStockThenRestockedSameKeySucceeds(): void
    {
        self::resetDatabase(0);
        $key = self::uuid();
        $body = self::orderBody();

        $first = self::post($key, $body);
        self::assertSame(409, $first['status']);
        self::assertSame('OUT_OF_STOCK', $first['body']['error']['code']);
        self::assertSame(0, self::orderCount());

        self::setStock(5);
        $second = self::post($key, $body);

        self::assertSame(201, $second['status']);
        self::assertSame(1, self::orderCount());
        self::assertSame(4, self::stock());
        self::assertSame($key, self::onlyOrder()['idempotency_key']);
    }

    #[DataProvider('fiveRuns')]
    public function testTwentyParallelRequestsWithSameKeyDifferentPhonesCreateOneOrder(int $run): void
    {
        // Different phones take different advisory locks, so only the
        // UNIQUE rule on idempotency_key can stop the extra orders.
        $key = self::uuid();
        $requests = [];
        for ($i = 0; $i < self::SERVER_COUNT; $i++) {
            $requests[] = ['key' => $key, 'body' => self::orderBody(phone: sprintf('01710000%03d', $i))];
        }

        $responses = self::parallelPost($requests);

        self::assertSame(['201' => 1, '409 KEY_REUSED' => 19], self::outcomes($responses), "run $run");
        $ids = array_unique(array_map(
            static fn (array $r): string => (string) ($r['body']['orderId'] ?? $r['body']['error']['orderId']),
            $responses,
        ));
        self::assertCount(1, $ids, 'KEY_REUSED points at the original order.');

        self::assertSame(1, self::orderCount());
        self::assertSame(self::START_STOCK - 1, self::stock(), 'Stock reduced once.');
        $winner = array_search(201, array_column($responses, 'status'), true);
        $order = self::onlyOrder();
        self::assertSame(reset($ids), $order['id']);
        self::assertSame('+88' . $requests[$winner]['body']['phone'], $order['phone']);
    }

    // ---------------------------------------------------------------
    // Validation and keys
    // ---------------------------------------------------------------

    /** @return array<string, array{string|null, array<string, mixed>|string, string, string|null}> */
    public static function invalidRequests(): array
    {
        $valid = self::orderBody();
        $without = static function (string $field) use ($valid): array {
            unset($valid[$field]);

            return $valid;
        };
        $key = 'VALID';

        return [
            'missing key' => [null, $valid, 'INVALID_KEY', null],
            'key is not a UUID' => ['not-a-uuid', $valid, 'INVALID_KEY', null],
            'key is one character short' => ['123e4567-e89b-42d3-a456-42661417400', $valid, 'INVALID_KEY', null],
            'body is not JSON' => [$key, '{"productId": 1,', 'INVALID_JSON', null],
            'body is a JSON array' => [$key, '[1, 2, 3]', 'INVALID_BODY', null],
            'productId missing' => [$key, $without('productId'), 'VALIDATION_FAILED', 'productId'],
            'productId zero' => [$key, ['productId' => 0] + $valid, 'VALIDATION_FAILED', 'productId'],
            'productId as text' => [$key, ['productId' => '1'] + $valid, 'VALIDATION_FAILED', 'productId'],
            'quantity missing' => [$key, $without('quantity'), 'VALIDATION_FAILED', 'quantity'],
            'quantity zero' => [$key, ['quantity' => 0] + $valid, 'VALIDATION_FAILED', 'quantity'],
            'quantity eleven' => [$key, ['quantity' => 11] + $valid, 'VALIDATION_FAILED', 'quantity'],
            'quantity as text' => [$key, ['quantity' => '2'] + $valid, 'VALIDATION_FAILED', 'quantity'],
            'quantity with decimals' => [$key, ['quantity' => 1.5] + $valid, 'VALIDATION_FAILED', 'quantity'],
            'name missing' => [$key, $without('name'), 'VALIDATION_FAILED', 'name'],
            'name blank' => [$key, ['name' => '   '] + $valid, 'VALIDATION_FAILED', 'name'],
            'name too long' => [$key, ['name' => str_repeat('a', 101)] + $valid, 'VALIDATION_FAILED', 'name'],
            'phone missing' => [$key, $without('phone'), 'VALIDATION_FAILED', 'phone'],
            'phone too short' => [$key, ['phone' => '0171234567'] + $valid, 'VALIDATION_FAILED', 'phone'],
            'phone not a mobile number' => [$key, ['phone' => '01212345678'] + $valid, 'VALIDATION_FAILED', 'phone'],
            'phone with letters' => [$key, ['phone' => '0171234567a'] + $valid, 'VALIDATION_FAILED', 'phone'],
            'confirmDuplicate not true or false' => [$key, ['confirmDuplicate' => 'yes'] + $valid, 'VALIDATION_FAILED', 'confirmDuplicate'],
        ];
    }

    /** @param array<string, mixed>|string $body */
    #[DataProvider('invalidRequests')]
    public function testInvalidRequestIsRejectedWithoutCreatingAnOrder(?string $key, array|string $body, string $code, ?string $field): void
    {
        $response = self::post($key === 'VALID' ? self::uuid() : $key, $body);

        self::assertSame(400, $response['status']);
        self::assertSame($code, $response['body']['error']['code'] ?? null);
        self::assertIsString($response['body']['error']['message']);
        if ($field !== null) {
            self::assertArrayHasKey($field, $response['body']['error']['fields']);
        }
        self::assertSame(0, self::orderCount());
        self::assertSame(self::START_STOCK, self::stock());
    }

    public function testUnknownProductReturns404(): void
    {
        $response = self::post(self::uuid(), self::orderBody(productId: 999));

        self::assertSame(404, $response['status']);
        self::assertSame('PRODUCT_NOT_FOUND', $response['body']['error']['code']);
        self::assertSame(0, self::orderCount());
    }

    public function testPhoneFormatsAreTheSameCustomer(): void
    {
        $key = self::uuid();
        $first = self::post($key, self::orderBody(phone: '+8801712345678'));
        $second = self::post($key, self::orderBody(phone: '8801712345678'));
        $third = self::post($key, self::orderBody(phone: '01712-345 678'));

        self::assertSame([201, 200, 200], [$first['status'], $second['status'], $third['status']]);
        self::assertSame($first['body']['orderId'], $second['body']['orderId']);
        self::assertSame($first['body']['orderId'], $third['body']['orderId']);
        self::assertSame(1, self::orderCount());
        self::assertSame('+8801712345678', self::onlyOrder()['phone']);
    }

    // ---------------------------------------------------------------
    // GET endpoints
    // ---------------------------------------------------------------

    public function testGetProduct(): void
    {
        $found = self::get('/api/products/1');
        self::assertSame(200, $found['status']);
        self::assertSame(['id' => 1, 'name' => 'Cholo Sneakers', 'price' => self::PRICE, 'stock' => self::START_STOCK], $found['body']);

        self::assertSame(404, self::get('/api/products/999')['status']);
        self::assertSame(404, self::get('/api/products/abc')['status']);
    }

    public function testByKeyFindsAnExistingOrder(): void
    {
        $key = self::uuid();
        $created = self::post($key, self::orderBody());
        self::assertSame(201, $created['status']);

        $found = self::get('/api/orders/by-key/' . $key);

        self::assertSame(200, $found['status']);
        self::assertSame(['orderId' => $created['body']['orderId']], $found['body']);
    }

    public function testByKeyReturns404ForAMissingKey(): void
    {
        $missing = self::get('/api/orders/by-key/' . self::uuid());
        self::assertSame(404, $missing['status']);
        self::assertSame('ORDER_NOT_FOUND', $missing['body']['error']['code']);

        self::assertSame(404, self::get('/api/orders/by-key/not-a-uuid')['status']);
    }

    public function testGetOrder(): void
    {
        $created = self::post(self::uuid(), self::orderBody(quantity: 2));
        self::assertSame(201, $created['status']);
        $orderId = $created['body']['orderId'];

        $found = self::get('/api/orders/' . $orderId);

        self::assertSame(200, $found['status']);
        self::assertSame($orderId, $found['body']['orderId']);
        self::assertSame('Cholo Sneakers', $found['body']['productName']);
        self::assertSame(2, $found['body']['quantity']);
        self::assertSame(2 * self::PRICE, $found['body']['total']);
        self::assertMatchesRegularExpression('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/', $found['body']['createdAt']);

        self::assertSame(404, self::get('/api/orders/' . self::uuid())['status']);
        self::assertSame(404, self::get('/api/orders/not-a-uuid')['status']);
    }

    public function testNoGetEndpointReturnsTheCustomerNameOrPhone(): void
    {
        $name = 'Zebulon Quixotic-Testname';
        $key = self::uuid();
        $created = self::post($key, self::orderBody(name: $name, phone: '01998877665'));
        self::assertSame(201, $created['status']);
        $orderId = $created['body']['orderId'];

        $paths = [
            '/api/health',
            '/api/products/1',
            '/api/orders/by-key/' . $key,
            '/api/orders/' . $orderId,
            '/api/demo/stats',
        ];
        $requests = array_map(static fn (string $path): array => [$path, 0], $paths);
        $requests[] = ['/api/demo/stats', self::DEMO_SERVER];
        foreach ($requests as [$path, $server]) {
            $response = self::get($path, $server);
            if ($server === self::DEMO_SERVER) {
                self::assertSame(200, $response['status'], 'demo stats with DEMO_MODE=true');
            }
            $raw = strtolower($response['raw']);
            self::assertStringNotContainsString(strtolower($name), $raw, $path);
            self::assertStringNotContainsString('zebulon', $raw, $path);
            self::assertStringNotContainsString('1998877665', $raw, $path);
            foreach (['phone', 'customer_name', 'customername'] as $field) {
                self::assertStringNotContainsString('"' . $field . '"', $raw, $path);
            }
        }
    }

    public function testDemoStatsIs404WhenDemoModeIsOff(): void
    {
        $response = self::get('/api/demo/stats');

        self::assertSame(404, $response['status']);
        self::assertSame('NOT_FOUND', $response['body']['error']['code']);
    }

    public function testDemoStatsReturnsCountsWhenDemoModeIsOn(): void
    {
        $before = self::get('/api/demo/stats', self::DEMO_SERVER);
        self::assertSame(200, $before['status']);
        self::assertSame(['orderCount' => 0, 'stock' => self::START_STOCK], $before['body']);

        self::assertSame(201, self::post(self::uuid(), self::orderBody(quantity: 1, phone: '01711111111'))['status']);
        self::assertSame(201, self::post(self::uuid(), self::orderBody(quantity: 2, phone: '01822222222'))['status']);

        $after = self::get('/api/demo/stats', self::DEMO_SERVER);

        self::assertSame(200, $after['status']);
        // Exactly these two fields: no names or phone numbers.
        self::assertSame(['orderCount' => 2, 'stock' => self::START_STOCK - 3], $after['body']);
        self::assertSame(self::orderCount(), $after['body']['orderCount']);
        self::assertSame(self::stock(), $after['body']['stock']);
    }

    // ---------------------------------------------------------------
    // Helpers: request bodies and results
    // ---------------------------------------------------------------

    /** @return array<string, mixed> */
    private static function orderBody(
        int $productId = self::PRODUCT_ID,
        int $quantity = 1,
        string $name = 'Test Customer',
        string $phone = '01712345678',
    ): array {
        return ['productId' => $productId, 'quantity' => $quantity, 'name' => $name, 'phone' => $phone];
    }

    private static function uuid(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);

        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }

    /**
     * Counts responses by status, plus the error code for errors.
     *
     * @param list<array{status: int, body: array<string, mixed>|null, raw: string}> $responses
     * @return array<string, int>
     */
    private static function outcomes(array $responses): array
    {
        $counts = [];
        foreach ($responses as $response) {
            $label = (string) $response['status'];
            if (isset($response['body']['error']['code'])) {
                $label .= ' ' . $response['body']['error']['code'];
            }
            $counts[$label] = ($counts[$label] ?? 0) + 1;
        }
        ksort($counts, SORT_STRING);

        return $counts;
    }

    // ---------------------------------------------------------------
    // Helpers: HTTP
    // ---------------------------------------------------------------

    /** @return array{status: int, body: array<string, mixed>|null, raw: string} */
    private static function get(string $path, int $server = 0): array
    {
        $ch = self::handle('GET', $path, $server);
        $raw = curl_exec($ch);
        if (!is_string($raw)) {
            throw new RuntimeException('GET ' . $path . ' failed: ' . curl_error($ch));
        }

        return self::response($ch, $raw);
    }

    /**
     * @param array<string, mixed>|string $body
     * @return array{status: int, body: array<string, mixed>|null, raw: string}
     */
    private static function post(?string $key, array|string $body): array
    {
        $ch = self::handle('POST', '/api/orders', 0, $key, $body);
        $raw = curl_exec($ch);
        if (!is_string($raw)) {
            throw new RuntimeException('POST /api/orders failed: ' . curl_error($ch));
        }

        return self::response($ch, $raw);
    }

    /**
     * Sends request i to server i, all at the same moment.
     *
     * @param list<array{key: string, body: array<string, mixed>}> $requests
     * @return list<array{status: int, body: array<string, mixed>|null, raw: string}>
     */
    private static function parallelPost(array $requests): array
    {
        self::assertLessThanOrEqual(count(self::$servers), count($requests));

        $multi = curl_multi_init();
        $handles = [];
        foreach ($requests as $i => $request) {
            $handles[$i] = self::handle('POST', '/api/orders', $i, $request['key'], $request['body']);
            curl_multi_add_handle($multi, $handles[$i]);
        }

        $errors = [];
        do {
            $status = curl_multi_exec($multi, $running);
            while (($info = curl_multi_info_read($multi)) !== false) {
                if ($info['result'] !== CURLE_OK) {
                    $errors[] = curl_strerror($info['result']);
                }
            }
            if ($running > 0) {
                curl_multi_select($multi, 1.0);
            }
        } while ($running > 0 && $status === CURLM_OK);

        $responses = [];
        foreach ($handles as $ch) {
            $responses[] = self::response($ch, (string) curl_multi_getcontent($ch));
            curl_multi_remove_handle($multi, $ch);
        }
        curl_multi_close($multi);

        if ($status !== CURLM_OK || $errors !== []) {
            throw new RuntimeException('Parallel requests failed: ' . implode('; ', array_unique($errors)));
        }

        return $responses;
    }

    /** @param array<string, mixed>|string|null $body */
    private static function handle(string $method, string $path, int $server, ?string $key = null, array|string|null $body = null): CurlHandle
    {
        $ch = curl_init('http://127.0.0.1:' . self::$servers[$server]['port'] . $path);
        $headers = ['Accept: application/json'];
        if ($key !== null) {
            $headers[] = 'Idempotency-Key: ' . $key;
        }
        if ($body !== null) {
            $headers[] = 'Content-Type: application/json';
            curl_setopt($ch, CURLOPT_POSTFIELDS, is_string($body) ? $body : json_encode($body, JSON_THROW_ON_ERROR));
        }
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => self::REQUEST_TIMEOUT_SECONDS,
        ]);

        return $ch;
    }

    /** @return array{status: int, body: array<string, mixed>|null, raw: string} */
    private static function response(CurlHandle $ch, string $raw): array
    {
        $decoded = json_decode($raw, true);

        return [
            'status' => (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE),
            'body' => is_array($decoded) ? $decoded : null,
            'raw' => $raw,
        ];
    }

    // ---------------------------------------------------------------
    // Helpers: test database (TEST_DATABASE_URL only)
    // ---------------------------------------------------------------

    private static function testUrl(): string
    {
        $url = Config::get('TEST_DATABASE_URL');
        if ($url === null) {
            throw new RuntimeException('TEST_DATABASE_URL is not set.');
        }

        return $url;
    }

    /**
     * @param array<string, mixed> $params
     * @return list<array<string, mixed>>
     */
    private static function sql(string $query, array $params = []): array
    {
        try {
            $stmt = self::$db?->prepare($query) ?? throw new RuntimeException('No test database connection.');
            $stmt->execute($params);

            return $stmt->columnCount() > 0 ? $stmt->fetchAll() : [];
        } catch (PDOException $e) {
            throw new RuntimeException('Test database error: ' . Database::redact($e->getMessage()));
        }
    }

    private static function resetDatabase(int $stock): void
    {
        self::sql('DELETE FROM orders');
        self::sql('DELETE FROM products WHERE id <> :id', ['id' => self::PRODUCT_ID]);
        self::sql(
            "INSERT INTO products (id, name, price, stock) VALUES (:id, 'Cholo Sneakers', :price, :stock)
             ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, price = EXCLUDED.price, stock = EXCLUDED.stock",
            ['id' => self::PRODUCT_ID, 'price' => self::PRICE, 'stock' => $stock],
        );
    }

    private static function setStock(int $stock): void
    {
        self::sql('UPDATE products SET stock = :stock WHERE id = :id', ['stock' => $stock, 'id' => self::PRODUCT_ID]);
    }

    private static function orderCount(): int
    {
        return (int) self::sql('SELECT count(*) AS n FROM orders')[0]['n'];
    }

    private static function stock(): int
    {
        return (int) self::sql('SELECT stock FROM products WHERE id = :id', ['id' => self::PRODUCT_ID])[0]['stock'];
    }

    /** @return array{id: string, idempotency_key: string, quantity: int, total: int, phone: string} */
    private static function onlyOrder(): array
    {
        $rows = self::sql('SELECT id, idempotency_key, quantity, total, phone FROM orders');
        self::assertCount(1, $rows);

        return [
            'id' => (string) $rows[0]['id'],
            'idempotency_key' => (string) $rows[0]['idempotency_key'],
            'quantity' => (int) $rows[0]['quantity'],
            'total' => (int) $rows[0]['total'],
            'phone' => (string) $rows[0]['phone'],
        ];
    }

    // ---------------------------------------------------------------
    // Helpers: PHP test servers
    // ---------------------------------------------------------------

    private static function startServers(): void
    {
        $public = realpath(__DIR__ . '/../public');
        if ($public === false) {
            throw new RuntimeException('backend/public not found.');
        }

        // Each server gets the test database as DATABASE_URL. Real
        // environment variables take priority over .env, so the servers
        // never use the main database. DEMO_MODE is forced off, except on
        // the one extra demo server.
        $env = getenv();
        $env['DATABASE_URL'] = self::testUrl();

        try {
            foreach (self::freePorts(self::SERVER_COUNT + 1) as $index => $port) {
                $env['DEMO_MODE'] = $index === self::DEMO_SERVER ? 'true' : 'false';
                $log = tempnam(sys_get_temp_dir(), 'sneaks-test-server-');
                if ($log === false) {
                    throw new RuntimeException('Could not create a log file for a test server.');
                }
                $process = proc_open(
                    [PHP_BINARY, '-S', '127.0.0.1:' . $port, '-t', $public, $public . DIRECTORY_SEPARATOR . 'index.php'],
                    [0 => ['pipe', 'r'], 1 => ['file', $log, 'a'], 2 => ['file', $log, 'a']],
                    $pipes,
                    $public,
                    $env,
                );
                if (!is_resource($process)) {
                    @unlink($log);
                    throw new RuntimeException("Could not start a PHP server on port {$port}.");
                }
                fclose($pipes[0]);
                self::$servers[] = ['process' => $process, 'port' => $port, 'log' => $log];
            }
            self::waitUntilReady();
        } catch (Throwable $e) {
            self::stopServers();
            throw $e;
        }
    }

    private static function waitUntilReady(): void
    {
        $deadline = microtime(true) + self::STARTUP_TIMEOUT_SECONDS;
        $waiting = array_keys(self::$servers);

        while ($waiting !== []) {
            foreach ($waiting as $index => $i) {
                $server = self::$servers[$i];
                if (!proc_get_status($server['process'])['running']) {
                    $log = (string) @file_get_contents($server['log']);
                    throw new RuntimeException("Test server on port {$server['port']} exited: " . Database::redact(substr($log, -500)));
                }
                $ch = curl_init('http://127.0.0.1:' . $server['port'] . '/api/health');
                curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 2]);
                $body = curl_exec($ch);
                if ($body === '{"ok":true}' && curl_getinfo($ch, CURLINFO_RESPONSE_CODE) === 200) {
                    unset($waiting[$index]);
                }
            }
            if ($waiting !== [] && microtime(true) > $deadline) {
                throw new RuntimeException(count($waiting) . ' test servers were not ready after ' . self::STARTUP_TIMEOUT_SECONDS . ' seconds.');
            }
            if ($waiting !== []) {
                usleep(100_000);
            }
        }
    }

    /** Stops every test server. Public so it can run at shutdown. */
    public static function stopServers(): void
    {
        foreach (self::$servers as $server) {
            if (is_resource($server['process'])) {
                proc_terminate($server['process']);
                proc_close($server['process']);
            }
            @unlink($server['log']);
        }
        self::$servers = [];
    }

    /** @return list<int> */
    private static function freePorts(int $count): array
    {
        // Hold every socket open until all ports are chosen, so they differ.
        $sockets = [];
        $ports = [];
        for ($i = 0; $i < $count; $i++) {
            $socket = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
            if ($socket === false) {
                throw new RuntimeException("Could not find a free port: {$error}");
            }
            $name = (string) stream_socket_get_name($socket, false);
            $ports[] = (int) substr($name, strrpos($name, ':') + 1);
            $sockets[] = $socket;
        }
        foreach ($sockets as $socket) {
            fclose($socket);
        }

        return $ports;
    }
}
