<?php

declare(strict_types=1);

namespace SneaksFreak;

/**
 * Checks an order request, normalises the phone number and builds the
 * request hash that is compared when an idempotency key is reused.
 *
 * `total` is the total the browser showed. It is only compared with the
 * database price (PRICE_CHANGED), never used as the price.
 *
 * @phpstan-type OrderInput array{productId: int, quantity: int, name: string, phone: string, total: int, confirmDuplicate: bool}
 */
final class OrderValidator
{
    public const MIN_QUANTITY = 1;
    public const MAX_QUANTITY = 10;
    public const MAX_NAME_LENGTH = 100;

    /** Returns the key in lower case, or null if it is not a UUID. */
    public static function normaliseKey(mixed $key): ?string
    {
        if (!is_string($key)) {
            return null;
        }
        $key = strtolower(trim($key));

        return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $key) === 1 ? $key : null;
    }

    /**
     * Bangladeshi mobile numbers: +8801..., 8801... and 01... all become
     * +8801XXXXXXXXX. Spaces, dashes, dots and brackets are ignored.
     */
    public static function normalisePhone(string $phone): ?string
    {
        $compact = preg_replace('/[\s\-().]/u', '', $phone);
        if (!is_string($compact) || preg_match('/^(?:\+?88)?(01[3-9]\d{8})$/', $compact, $m) !== 1) {
            return null;
        }

        return '+88' . $m[1];
    }

    /**
     * @return array{0: OrderInput|null, 1: array<string, string>} the order, or field errors
     */
    public static function validate(mixed $body): array
    {
        if (!is_array($body)) {
            return [null, ['body' => 'Send the order as a JSON object.']];
        }

        $errors = [];

        $productId = $body['productId'] ?? null;
        if (!is_int($productId) || $productId < 1) {
            $errors['productId'] = 'Choose a valid product.';
        }

        $quantity = $body['quantity'] ?? null;
        if (!is_int($quantity) || $quantity < self::MIN_QUANTITY || $quantity > self::MAX_QUANTITY) {
            $errors['quantity'] = sprintf('Choose between %d and %d pairs.', self::MIN_QUANTITY, self::MAX_QUANTITY);
        }

        $name = $body['name'] ?? null;
        if (is_string($name)) {
            $name = preg_replace('/\s+/u', ' ', trim($name));
        }
        if (!is_string($name) || $name === '') {
            $errors['name'] = 'Enter your name.';
        } elseif (mb_strlen($name) > self::MAX_NAME_LENGTH) {
            $errors['name'] = sprintf('Use at most %d characters.', self::MAX_NAME_LENGTH);
        } elseif (preg_match('/\p{Cc}/u', $name) === 1) {
            $errors['name'] = 'Remove special characters from your name.';
        }

        $phone = $body['phone'] ?? null;
        $phone = is_string($phone) ? self::normalisePhone($phone) : null;
        if ($phone === null) {
            $errors['phone'] = 'Enter a Bangladeshi mobile number, such as 01712345678.';
        }

        $total = $body['total'] ?? null;
        if (!is_int($total) || $total < 0) {
            $errors['total'] = 'The order total is missing. Reload the page and try again.';
        }

        $confirmDuplicate = $body['confirmDuplicate'] ?? false;
        if (!is_bool($confirmDuplicate)) {
            $errors['confirmDuplicate'] = 'Must be true or false.';
        }

        if ($errors !== []) {
            return [null, $errors];
        }

        /** @var int $productId @var int $quantity @var string $name @var string $phone @var int $total @var bool $confirmDuplicate */
        return [[
            'productId' => $productId,
            'quantity' => $quantity,
            'name' => $name,
            'phone' => $phone,
            'total' => $total,
            'confirmDuplicate' => $confirmDuplicate,
        ], []];
    }

    /**
     * SHA-256 of product, quantity, name and phone. confirmDuplicate and
     * total are left out on purpose: they are not order details.
     *
     * @param OrderInput $order
     */
    public static function requestHash(array $order): string
    {
        return hash('sha256', json_encode(
            [$order['productId'], $order['quantity'], $order['name'], $order['phone']],
            JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR,
        ));
    }
}
