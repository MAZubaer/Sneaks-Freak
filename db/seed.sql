-- Prices are whole taka. Running this again keeps the existing row and its stock.
INSERT INTO products (id, name, price, stock)
VALUES (1, 'Cholo Sneakers', 1850, 50)
ON CONFLICT (id) DO NOTHING;
