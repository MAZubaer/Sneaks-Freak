# syntax=docker/dockerfile:1
#
# Sneaks Freak: one container that serves the React build and the PHP API
# with Apache (never PHP's built-in server). Listens on $PORT (Render).

# ---------------------------------------------------------------------------
# 1. Build the React app with Node.
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS web
WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
# Typecheck the app code, then build. (The browser tests are not in the image.)
RUN npx tsc -p tsconfig.app.json && npx vite build

# ---------------------------------------------------------------------------
# 2. Apache + PHP 8.2 with pdo_pgsql.
# ---------------------------------------------------------------------------
FROM php:8.2-apache

RUN apt-get update \
 && apt-get install -y --no-install-recommends libpq5 libpq-dev \
 && docker-php-ext-install pdo_pgsql \
 && apt-get purge -y --auto-remove libpq-dev \
 && rm -rf /var/lib/apt/lists/*

# Production PHP settings: errors are logged (to Apache's error log, which is
# the container's stderr), never shown.
RUN mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"
COPY docker/php.ini "$PHP_INI_DIR/conf.d/zz-sneaks-freak.ini"

# Apache: listen on $PORT, serve the React build, send /api to PHP.
ENV PORT=10000
RUN a2enmod rewrite headers \
 && echo 'Listen ${PORT}' > /etc/apache2/ports.conf
COPY docker/apache.conf /etc/apache2/sites-available/000-default.conf

# Backend: production dependencies only (no PHPUnit, no tests).
WORKDIR /var/www/backend
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
COPY backend/composer.json backend/composer.lock ./
COPY backend/src ./src
COPY backend/public ./public
RUN COMPOSER_ALLOW_SUPERUSER=1 composer install --no-dev --no-interaction --no-progress --optimize-autoloader \
 && rm /usr/local/bin/composer

# Frontend: the built files only.
COPY --from=web /app/frontend/dist/ /var/www/html/

# Secrets come from Render's environment variables, never from a file. Stop
# the build if any .env file got into the app folders.
RUN if find /var/www \( -name '.env' -o -name '.env.*' \) | grep -q .; then \
      echo 'A .env file is in the image. Check .dockerignore.' >&2; exit 1; \
    fi

WORKDIR /var/www
# The php:8.2-apache image starts Apache in the foreground (apache2-foreground).
