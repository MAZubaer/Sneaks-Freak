<?php

declare(strict_types=1);

require __DIR__ . '/../vendor/autoload.php';

// Never show PHP errors to the browser; log them instead.
ini_set('display_errors', '0');
ini_set('log_errors', '1');
error_reporting(E_ALL);

/** @param array<string, mixed> $data */
function send_json(int $status, array $data): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

function send_error(int $status, string $code, string $message): void
{
    send_json($status, ['error' => ['code' => $code, 'message' => $message]]);
}

set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

set_exception_handler(static function (Throwable $e): void {
    error_log((string) $e);
    if (!headers_sent()) {
        send_error(500, 'SERVER_ERROR', 'Something went wrong. Please try again.');
    }
});

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$path = is_string($path) && $path !== '/' ? rtrim($path, '/') : '/';

// Routes
if ($path === '/api/health') {
    if ($method !== 'GET') {
        header('Allow: GET');
        send_error(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
        return;
    }
    send_json(200, ['ok' => true]);
    return;
}

send_error(404, 'NOT_FOUND', 'Not found.');
