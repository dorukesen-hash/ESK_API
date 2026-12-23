#!/usr/bin/env bash
# Runs the test suite without touching any live service: every host, URL,
# key and secret from .env is replaced by an unreachable fake. dotenv does
# not override variables that are already set.
cd "$(dirname "$0")/.."
export DATABASE_URL=postgres://x:x@127.0.0.1:1/x DATABASE_HOST=127.0.0.1 DATABASE_PORT=1 \
  DATABASE_NAME=x DATABASE_USER=x DATABASE_PASSWORD=x DATAAPI_DB_PASS=x \
  SMPT_HOST=127.0.0.1 SMPT_PORT=1 SMPT_SERVICE=fake SMPT_MAIL=fake@example.invalid SMPT_PASSWORD=x \
  BACKEND_URL=http://127.0.0.1:1 FRONTEND_URL=http://127.0.0.1:1 CDN_URL=http://127.0.0.1:1 \
  STRIPE_SECRET_KEY=sk_test_fake STRIPE_WEBHOOK_SECRET=whsec_fake TAIBETA_API_KEY=fake \
  R2_ENDPOINT=http://127.0.0.1:1 R2_ACCESS_ID_KEY=x R2_SECRET_ACCESS_KEY=x R2_BUCKET=x R2_TOKEN_VALUE=x \
  UPS_CLIENT_ID=x UPS_CLIENT_SECRET=x UPS_ACCOUNT_NUMBER=x UPS_BASE_URL=http://127.0.0.1:1 \
  GOOGLE_CLIENT_ID=x GOOGLE_CLIENT_SECRET=x GOOGLE_REDIRECT_URI=http://127.0.0.1:1 \
  JWT_SECRET=fake JWT_REFRESH_SECRET=fake USER_TOKEN_KEY=fake USER_REF_TOKEN_KEY=fake \
  ORDER_NOTIFY_EMAIL=fake@example.invalid
exec node --test "$@"
