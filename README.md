# ESK Packaging API

Express 4 API behind the ESK Packaging storefront and admin panel: catalog,
accounts, cart pricing, shipping quotes (UPS and Taibeta freight), Stripe
checkout, orders, invoices. Data is in PostgreSQL through Sequelize 6.

Endpoint list: [API_DOCUMENTATION.md](./API_DOCUMENTATION.md).

## Requirements

- Node.js 22.12 or newer (`engines` in `package.json`)
- PostgreSQL, reached through `DATABASE_URL`
- Keys for Stripe, UPS, Taibeta, Cloudflare R2, SMTP and Google OAuth for the
  features that use them. Every variable name is listed in `.env.example`.

## Install

```bash
npm ci
cp .env.example .env   # then fill in the values
```

On start (`npm start`, or `npm run dev` with nodemon) the API runs
`sequelize.sync()`, adds the columns listed in `db/index.js` and the unique
order-number index, then listens on `PORT` (default 8000). If that sync fails
the process exits.

## Tests

**Warning:** `.env` may point at the live database and real Stripe, UPS and
SMTP keys. `npm test` and plain `node --test` load it. Do not run them locally
unless `.env` points only at local services.

Run tests locally like this instead:

```bash
npm run test:offline                                        # whole suite
bash scripts/test-offline.sh routes/servicesRouter.test.js  # one file
```

`scripts/test-offline.sh` replaces every host, URL, key and secret with an
unreachable fake before the tests start (dotenv never overrides a variable
that is already set). The tests that need a database (`utils/stock.test.js`,
`utils/shippingQuotes.test.js`, `routes/orderRouter.test.js`) fail offline
with `ECONNREFUSED`; that is expected.

CI (`.github/workflows/ci.yml`) runs the whole suite, database tests
included, against an empty Postgres service container on every pull request
and on pushes to `development` and `production`.

## Branches

- `development`: day-to-day work; feature branches merge here.
- `production`: what is live. A merge to `production` deploys to Railway.

## Checkout flow

- `POST /api/checkout/sessions` (`controller/checkoutController.js`) writes
  the order at once as `PENDING_PAYMENT`, with prices frozen, stock reserved
  and the discount use counted, and creates the Stripe PaymentIntent.
- `POST /api/stripe/webhook` (`controller/stripeController.js`, mounted in
  `app.js` with a raw body for signature checks) turns the pending order into
  a paid order on `payment_intent.succeeded` (`confirmOrderPayment` in
  `controller/orderController.js`).
- The sweep (`sweepPendingOrders`, started from `index.js` after the database
  sync and then every 5 minutes) settles paid checkouts whose webhook was
  missed and removes abandoned ones.
- `POST /api/checkout/sessions/status` lets the confirmation page poll the
  result.
