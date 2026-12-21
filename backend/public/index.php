<?php

declare(strict_types=1);

require __DIR__ . '/../vendor/autoload.php';

use SneaksFreak\Config;
use SneaksFreak\Database;
use SneaksFreak\OrderService;
use SneaksFreak\OrderValidator;

// Never show PHP errors to the browser; log them instead.
ini_set('display_errors', '0');
ini_set('log_errors', '1');
ini_set('zend.exception_ignore_args', '1');
error_reporting(E_ALL);

const MAX_BODY_BYTES = 10_000;
const UUID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** @param array<string, mixed> $data */
function send_json(int $status, array $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

/** @param array<string, mixed> $extra */
function send_error(int $status, string $code, string $message, array $extra = []): void
{
    send_json($status, ['error' => ['code' => $code, 'message' => $message] + $extra]);
}

function send_not_found(): void
{
    send_error(404, 'NOT_FOUND', 'Not found.');
}

/** Logs an exception with every part of the database URLs hidden. */
function log_exception(Throwable $e): void
{
    $text = sprintf(
        "%s: %s in %s:%d\n%s",
        get_class($e),
        $e->getMessage(),
        $e->getFile(),
        $e->getLine(),
        $e->getTraceAsString(),
    );
    error_log(Database::redact($text));
}

function order_service(): OrderService
{
    static $service = null;

    return $service ??= new OrderService(Database::connect());
}

/**
 * The customer's IP address, for the rate limit. With TRUST_PROXY=true
 * (Render), the last X-Forwarded-For entry: the one the proxy adds. Earlier
 * entries can be sent by the customer, so they are never used. Otherwise, or
 * when the header holds no valid address, the connection's address.
 */
function client_ip(): string
{
    $remote = normalise_ip($_SERVER['REMOTE_ADDR'] ?? '') ?? 'unknown';
    if (strtolower(Config::get('TRUST_PROXY') ?? '') !== 'true') {
        return $remote;
    }
    $header = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
    $entries = is_string($header) ? explode(',', $header) : [];

    return normalise_ip((string) end($entries)) ?? $remote;
}

/**
 * TEMPORARY, only with IP_DEBUG=true: writes one line to the server log (never
 * to the browser) with the headers that may hold the customer's address and
 * the address the rate limit chooses, to check TRUST_PROXY on Render.
 */
function log_ip_check(): void
{
    if (strtolower(Config::get('IP_DEBUG') ?? '') !== 'true') {
        return;
    }
    $header = static function (string $name): ?string {
        $value = $_SERVER[$name] ?? null;

        return is_string($value) ? substr($value, 0, 500) : null;
    };
    $forwardedFor = $header('HTTP_X_FORWARDED_FOR');

    error_log('IP check: ' . json_encode([
        'xForwardedFor' => $forwardedFor === null ? [] : array_map('trim', explode(',', $forwardedFor)),
        'trueClientIp' => $header('HTTP_TRUE_CLIENT_IP'),
        'cfConnectingIp' => $header('HTTP_CF_CONNECTING_IP'),
        'remoteAddr' => $header('REMOTE_ADDR'),
        'trustProxy' => strtolower(Config::get('TRUST_PROXY') ?? '') === 'true',
        'rateLimitIp' => client_ip(),
    ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR));
}

/** One spelling per address (lower case, shortest IPv6 form), or null. */
function normalise_ip(string $ip): ?string
{
    $ip = trim($ip);
    if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
        return null;
    }
    $packed = inet_pton($ip);

    return $packed === false ? null : (inet_ntop($packed) ?: null);
}

/** @param list<string> $allowed */
function method_allowed(string $method, array $allowed): bool
{
    if (in_array($method, $allowed, true)) {
        return true;
    }
    header('Allow: ' . implode(', ', $allowed));
    send_error(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');

    return false;
}

set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

set_exception_handler(static function (Throwable $e): void {
    log_exception($e);
    if (!headers_sent()) {
        send_error(500, 'SERVER_ERROR', 'Something went wrong. Please try again.');
    }
});

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$path = is_string($path) && $path !== '/' ? rtrim($path, '/') : '/';

if (str_starts_with($path, '/api/')) {
    log_ip_check();
}

// GET /api/health: never touches the database.
if ($path === '/api/health') {
    if (method_allowed($method, ['GET'])) {
        send_json(200, ['ok' => true]);
    }
    return;
}

// POST /api/orders
if ($path === '/api/orders') {
    if (!method_allowed($method, ['POST'])) {
        return;
    }
    // Finish the order even if the customer disconnects.
    ignore_user_abort(true);

    $key = OrderValidator::normaliseKey($_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? null);
    if ($key === null) {
        send_error(400, 'INVALID_KEY', 'The Idempotency-Key header must be a UUID.');
        return;
    }

    $raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
    if (!is_string($raw) || strlen($raw) > MAX_BODY_BYTES) {
        send_error(400, 'INVALID_BODY', 'The request body is too large.');
        return;
    }
    try {
        $decoded = json_decode($raw, false, 16, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        send_error(400, 'INVALID_JSON', 'The request body must be valid JSON.');
        return;
    }
    if (!$decoded instanceof stdClass) {
        send_error(400, 'INVALID_BODY', 'Send the order as a JSON object.');
        return;
    }

    [$order, $errors] = OrderValidator::validate(get_object_vars($decoded));
    if ($order === null) {
        send_error(400, 'VALIDATION_FAILED', 'Please check the highlighted fields.', ['fields' => $errors]);
        return;
    }

    $result = order_service()->placeOrder($key, $order, client_ip());
    send_json($result['status'], $result['body']);
    return;
}

// GET /api/products/:id
if (preg_match('#^/api/products/([^/]+)$#', $path, $m) === 1) {
    if (!method_allowed($method, ['GET'])) {
        return;
    }
    $product = preg_match('/^[1-9]\d{0,8}$/', $m[1]) === 1 ? order_service()->getProduct((int) $m[1]) : null;
    $product === null
        ? send_error(404, 'PRODUCT_NOT_FOUND', 'This product does not exist.')
        : send_json(200, $product);
    return;
}

// GET /api/orders/by-key/:key
if (preg_match('#^/api/orders/by-key/([^/]+)$#', $path, $m) === 1) {
    if (!method_allowed($method, ['GET'])) {
        return;
    }
    $key = OrderValidator::normaliseKey($m[1]);
    $orderId = $key === null ? null : order_service()->findOrderIdByKey($key);
    $orderId === null
        ? send_error(404, 'ORDER_NOT_FOUND', 'No order was found for this attempt.')
        : send_json(200, ['orderId' => $orderId]);
    return;
}

// GET /api/orders/:id
if (preg_match('#^/api/orders/([^/]+)$#', $path, $m) === 1) {
    if (!method_allowed($method, ['GET'])) {
        return;
    }
    $order = preg_match('/^' . UUID_PATTERN . '$/', $m[1]) === 1 ? order_service()->getOrder(strtolower($m[1])) : null;
    $order === null
        ? send_error(404, 'ORDER_NOT_FOUND', 'Order not found.')
        : send_json(200, $order);
    return;
}

// GET /api/demo/stats: only exists when DEMO_MODE=true.
if ($path === '/api/demo/stats') {
    if (strtolower(Config::get('DEMO_MODE') ?? '') !== 'true') {
        send_not_found();
        return;
    }
    if (method_allowed($method, ['GET'])) {
        send_json(200, order_service()->demoStats());
    }
    return;
}

send_not_found();
