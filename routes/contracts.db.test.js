const assert = require('node:assert/strict')
const test = require('node:test')

// Pins the response SHAPE (keys and types) of the endpoints ESK_FE_V2's
// checkout reads - see the field lists below. Runs the real app against a
// real Postgres (CI); skipped elsewhere, see utils/dbTest.js. Only Stripe and
// mail are replaced; every row written is removed again.
const stubModule = (path, exports) => {
    const file = require.resolve(path)
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
stubModule('../utils/sendEmail', async () => {})
const intents = new Map()
const fakeStripe = {
    paymentIntents: {
        create: async ({ amount }) => {
            const id = `pi_contract_${intents.size}_${Date.now()}`
            const intent = { id, amount, client_secret: `${id}_secret`, status: 'requires_payment_method', currency: 'usd' }
            intents.set(id, intent)
            return intent
        },
        retrieve: async (id) => ({ ...intents.get(id) }),
        cancel: async () => ({}),
    },
    refunds: { list: async () => ({ data: [] }) },
}
stubModule('stripe', function FakeStripe() { return fakeStripe })

const db = require('../db')
const { Order, Customer, Variant, Carrier } = require('../db/models')
const dbTest = require('../utils/dbTest')
const { ensureOrderStatuses, removeSeededStatuses, removeOrders, unique } = dbTest

const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
// shape: 'number', 'string|null', [itemShape] (non-empty array) or { key: shape }.
const assertShape = (value, shape, path = 'body') => {
    if (typeof shape === 'string') {
        assert.ok(shape.split('|').includes(typeOf(value)), `${path}: expected ${shape}, got ${typeOf(value)}`)
    } else if (Array.isArray(shape)) {
        assert.equal(typeOf(value), 'array', path)
        assert.ok(value.length > 0, `${path} is empty`)
        value.forEach((item, index) => assertShape(item, shape[0], `${path}[${index}]`))
    } else {
        assert.equal(typeOf(value), 'object', path)
        for (const [key, sub] of Object.entries(shape)) assertShape(value[key], sub, `${path}.${key}`)
    }
}

// lib/cartPricing.js priceCart, hooks/useCartQuote.js.
const QUOTE = {
    lines: [{ variantId: 'number', quantity: 'number', unitPrice: 'number', lineTotal: 'number', minQuantity: 'number', available: 'boolean', stock: 'number|null' }],
    itemsSubtotal: 'number', discountCode: 'string|null', discountAmount: 'number', subtotal: 'number',
    freeShipping: 'boolean', freeShippingThreshold: 'number',
}
const TOTALS = { itemsSubtotal: 'number', subtotal: 'number', discountAmount: 'number', shipping: 'number', total: 'number' }
// CheckoutView summaryRows / handleSelectShipping, lastOrderStore.
const SESSION = { paymentIntentId: 'string', clientSecret: 'string', ...TOTALS }
// OrderConfirmationView.
const STATUS = {
    status: 'string', orderNumber: 'string|null', email: 'string',
    lines: [{ title: 'string', sku: 'string', quantity: 'number', lineTotal: 'number', image: 'string|null' }],
    ...TOTALS,
}
// TrackOrderView, OrderDetailCard, orderHelpers.
const LOOKUP = [{
    id: 'number', orderNumber: 'string', uniqueId: 'string', createdAt: 'string', price: 'string', trackingNumber: 'string|null',
    amountRefunded: 'number', amountRemaining: 'number',
    orderitems: [{ id: 'number', title: 'string', code: 'string', price: 'string', quantity: 'number', variant_id: 'number|null', order_item_refunds: 'array' }],
    shipment: { name: 'string', firstline: 'string', secondline: 'string|null', city: 'string', state: 'string', zip: 'string', tracking: 'string|null', carrier: { name: 'string' } },
    orderstatus: { name: 'string' },
    billing: { name: 'string', firstline: 'string', secondline: 'string|null', city: 'string', state: 'string', zip: 'string' },
}]

dbTest('storefront response contracts', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const email = `contract-${s}@example.com`
    const app = require('../app')
    const server = app.listen(0)
    const call = async (method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
            method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
        })
        const json = await res.json()
        assert.equal(res.status, 200, JSON.stringify(json))
        return json
    }
    // $600 x 2: over the free-shipping threshold, so no carrier quote is needed.
    const variant = await Variant.create({ title: `Contract ${s}`, sku: `CT-${s}`, status: 'Available', stock_quantity: 10, one_four_units: 600 })
    const carrierExisted = await Carrier.count({ where: { name: 'Standard Shipping' } })
    const items = [{ variantId: variant.id, quantity: 2 }]
    const contact = { firstname: 'Jane', lastname: 'Doe', email, phone: '555', firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' }
    let session
    try {
        await t.test('POST /orders/quote', async () => {
            assertShape(await call('POST', '/orders/quote', { items }), QUOTE)
        })
        await t.test('POST /checkout/sessions', async () => {
            session = await call('POST', '/checkout/sessions', {
                items, shipping: { price: 0, carrier: 'Standard Shipping' }, billing: contact,
                recipient: { ...contact, name: 'Jane Doe', address: '1 Main' },
            })
            assertShape(session, SESSION)
        })
        const sessionBody = () => ({ paymentIntentId: session.paymentIntentId, clientSecret: session.clientSecret })
        await t.test('POST /checkout/sessions/status (pending, then paid)', async () => {
            const pending = await call('POST', '/checkout/sessions/status', sessionBody())
            assertShape(pending, STATUS)
            assert.equal(pending.status, 'pending')
            intents.get(session.paymentIntentId).status = 'succeeded'
            const paid = await call('POST', '/checkout/sessions/status', sessionBody())
            assertShape(paid, { ...STATUS, orderNumber: 'string' })
            assert.equal(paid.status, 'paid')
        })
        await t.test('GET /orders/lookup', async () => {
            const { orderNumber } = await call('POST', '/checkout/sessions/status', sessionBody())
            const orders = await call('GET', `/orders/lookup?email=${encodeURIComponent(email)}&orderNumber=${orderNumber}`)
            assertShape(orders, LOOKUP)
            assert.equal('stripePaymentIntentId' in orders[0], false)
        })
    } finally {
        server.close()
        const order = session && await Order.unscoped().findOne({ where: { stripePaymentIntentId: session.paymentIntentId }, paranoid: false })
        await removeOrders([order?.id])
        if (order?.customerId) await Customer.destroy({ where: { id: order.customerId } })
        await variant.destroy()
        if (!carrierExisted) await Carrier.destroy({ where: { name: 'Standard Shipping' } })
    }
})

test.after(async () => {
    if (process.env.NODE_ENV === 'test' && (await db.didSync)) await removeSeededStatuses()
    await db.close()
})
