<?php

declare(strict_types=1);

// Browser tests only (started by frontend/playwright.config.ts).
// Starts the API on 127.0.0.1:<port> with TEST_DATABASE_URL as DATABASE_URL,
// so the main database is never touched. Request logs go to a temp file.
//
// Usage: php serve.php <port> <demo-on|demo-off>

require __DIR__ . '/../test-database.php';

$port = (int) ($argv[1] ?? 0);
$demo = $argv[2] ?? '';
if ($port < 1024 || $port > 65535 || !in_array($demo, ['demo-on', 'demo-off'], true)) {
    sneaks_tests_stop('Usage: php serve.php <port> <demo-on|demo-off>');
}

$env = getenv();
$env['DATABASE_URL'] = sneaks_test_database_url();
$env['DEMO_MODE'] = $demo === 'demo-on' ? 'true' : 'false';
// Browser tests use the connection's address (127.0.0.1) for the rate limit.
$env['TRUST_PROXY'] = 'false';

$public = realpath(__DIR__ . '/../../public');
if ($public === false) {
    sneaks_tests_stop('backend/public not found.');
}
$log = sys_get_temp_dir() . DIRECTORY_SEPARATOR . "sneaks-freak-e2e-api-{$port}.log";

$process = proc_open(
    [PHP_BINARY, '-S', '127.0.0.1:' . $port, '-t', $public, $public . DIRECTORY_SEPARATOR . 'index.php'],
    [0 => ['pipe', 'r'], 1 => ['file', $log, 'w'], 2 => ['file', $log, 'a']],
    $pipes,
    $public,
    $env,
);
if (!is_resource($process)) {
    sneaks_tests_stop("Could not start the API on port {$port}.");
}
exit(proc_close($process));
