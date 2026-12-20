CREATE TABLE IF NOT EXISTS products (
  id    INT PRIMARY KEY,
  name  TEXT NOT NULL,
  price INT NOT NULL CHECK (price >= 0),
  stock INT NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,   -- the real guarantee
  request_hash    TEXT NOT NULL,
  product_id      INT NOT NULL REFERENCES products(id),
  quantity        INT NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  customer_name   TEXT NOT NULL,
  phone           TEXT NOT NULL,
  total           INT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_recent_idx
  ON orders (phone, product_id, created_at);

-- One row per new order, for the rate limit (PLAN.md section 6, step 7).
CREATE TABLE IF NOT EXISTS order_rate_limits (
  ip         TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_rate_limits_ip_idx
  ON order_rate_limits (ip, created_at);
