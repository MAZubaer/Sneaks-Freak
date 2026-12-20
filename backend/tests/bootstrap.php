<?php

declare(strict_types=1);

// Runs before any PHPUnit test: checks TEST_DATABASE_URL (missing or the
// main database stops the run) and applies the schema to the test database.

require __DIR__ . '/test-database.php';

sneaks_test_database_url();
sneaks_apply_test_schema();
