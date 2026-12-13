#!/bin/sh
set -eu

mkdir -p "${MARATON_DATA_DIR:-/var/lib/maraton}"
chown -R www-data:www-data "${MARATON_DATA_DIR:-/var/lib/maraton}" 2>/dev/null || true
chmod 750 "${MARATON_DATA_DIR:-/var/lib/maraton}" 2>/dev/null || true

php /usr/local/bin/maraton-backup.php

if [ "${1:-}" = apache2-foreground ] && [ -n "${MARATON_TELEGRAM_TOKEN:-}" ] && [ -n "${MARATON_TELEGRAM_CHAT_ID:-}" ]; then
    su -s /bin/sh www-data -c 'exec php /usr/local/bin/maraton-telegram.php' &
    export MARATON_ALERTS=1
fi
unset MARATON_TELEGRAM_TOKEN MARATON_TELEGRAM_CHAT_ID

exec "$@"
