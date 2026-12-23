const test = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')

// Runs the real order code against a real Postgres (CI); skipped elsewhere,
// see utils/dbTest.js. Only Stripe, mail and the audit log are replaced.
// Every row a test writes is removed again by that test.
const stubModule = (path, exports) => {
    const file = require.resolve(path)
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
const sent = []
stubModule('../utils/sendEmail', async (options) => { sent.push(options) })
stubModule('./orderAuditController', { logOrderChange: async () => {}, getOrderAuditLog: async () => [] })
const stripeCalls = []
const fakeStripe = {
    intent: null,
    paymentIntents: {
        retrieve: async (id) => { stripeCalls.push(['retrieve', id]); return { id, ...fakeStripe.intent } },
        cancel: async (id) => { stripeCalls.push(['cancel', id]); return {} },
    },
}
stubModule('stripe', function FakeStripe() { return fakeStripe })

const db = require('../db')
const models = require('../db/models')
const { Order, OrderItem, Customer, Shipment, User, Invoice, InvoiceLineItems, Transaction, Variant, Carrier, DiscountCode, DiscountCodeRedemption } = models
const Billing = require('../db/models/billing')
const dbTest = require('../utils/dbTest')
const { ensureOrderStatuses, removeSeededStatuses, removeOrders, unique } = dbTest
const { createManualOrder, confirmOrderPayment, PENDING_PAYMENT } = require('./orderController')
const { createCheckoutSession, sweepPendingOrders } = require('./checkoutController')

const waitFor = async (check, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
        if (await check()) return
    }
    throw new Error('timed out waiting')
}

// A checkout awaiting payment, as POST /checkout/sessions writes it: $100 of goods + $20 shipping.
const pendingCheckout = async (s, email, carrierId) => {
    const billing = { firstname: 'Jane', lastname: 'Doe', email, phone: '555', firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' }
    const order = await Order.create({
        name: 'Jane Doe', address: '1 Main', firstline: '1 Main', email, phone: '555', city: 'Dallas', state: 'TX', zip: '75243',
        shippingCharges: 20, price: 120, isPaid: false, stripePaymentIntentId: `pi_dbtest_${s}`, closure: PENDING_PAYMENT,
        userId: null, orderstatusId: 1, uniqueId: `dbt-${s}`,
        extra_informations: { checkout: { billing, carrierId, carrierName: 'DB test', totalDeci: 0, totalWeight: 0 } },
    })
    await OrderItem.create({ title: 'Box', code: 'DBT', price: 100, quantity: 2, orderId: order.id })
    return order
}

dbTest('manual order: a failure late in the transaction leaves no rows behind', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const email = `new-${s}@example.com`
    const variant = await Variant.create({ title: `DB test ${s}`, sku: `DBT-${s}`, status: 'Available', stock_quantity: 10 })
    const code = await DiscountCode.create({ code: `DBT${s}`, type: 'fixed', value: 5, maxUses: 10 })
    const counts = () => Promise.all([Order, OrderItem, Billing, Shipment, Invoice, InvoiceLineItems, DiscountCodeRedemption, Customer, User, Carrier]
        .map((model) => (model === Order ? Order.unscoped() : model).count({ paranoid: false })))
    const realCreate = InvoiceLineItems.create
    try {
        const before = await counts()
        InvoiceLineItems.create = async () => { throw new Error('invoice line failed') }
        await assert.rejects(() => createManualOrder({
            newCustomer: { name: 'New', email },
            items: [{ title: 'Box', price: '60', quantity: 3, variantId: variant.id }],
            isPaid: true,
            discountCode: code.code,
            shipping: { price: 7, carrier: `DB test carrier ${s}` },
        }, null), /invoice line failed/)
        InvoiceLineItems.create = realCreate

        assert.deepEqual(await counts(), before, 'order, items, billing, shipment, invoice, redemption, customer, user, carrier')
        assert.equal(await User.count({ where: { email } }), 0)
        assert.equal((await variant.reload()).stock_quantity, 10)
        assert.equal((await code.reload()).timesUsed, 0)
    } finally {
        InvoiceLineItems.create = realCreate
        await variant.destroy()
        await code.destroy()
    }
})

dbTest('manual order: a real order-number clash is detected by isOrderNumberClash and retried with the next number', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const customer = await Customer.create({ name: 'DB test', email: `clash-${s}@example.com` })
    const [[{ last }]] = await db.query(`SELECT MAX(CAST(order_number AS BIGINT)) AS last FROM "order" WHERE order_number ~ '^[0-9]+$'`)
    const taken = String(Math.max(Number(last) || 0, 100000) + 1) // what allocateOrderNumber hands out next
    const realCreate = Order.create
    const errors = []
    let attempts = 0
    const ids = []
    // Holds `taken` uncommitted and without the order-number lock, so the
    // manual order cannot see it when it reads the highest number.
    const blocker = await db.transaction()
    try {
        ids.push((await realCreate.call(Order, { uniqueId: `clash-${s}`, orderNumber: taken, closure: 'open', orderstatusId: 1, email: customer.email }, { transaction: blocker })).id)
        Order.create = function (...args) {
            attempts += 1
            return realCreate.apply(this, args).catch((err) => { errors.push(err); throw err })
        }
        const pending = createManualOrder({ customerId: customer.id, items: [{ title: 'Box', price: '10', quantity: 1 }] }, null)
        pending.catch(() => {})
        // The manual order's insert is now waiting on the uncommitted number.
        await waitFor(async () => (await db.query(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`))[0][0].n > 0)
        await blocker.commit()
        const order = await pending
        ids.push(order.id)

        assert.equal(attempts, 2, 'first insert clashed, second succeeded')
        assert.equal(errors.length, 1)
        assert.equal(errors[0].name, 'SequelizeUniqueConstraintError')
        assert.ok('order_number' in errors[0].fields, `fields: ${JSON.stringify(errors[0].fields)}`)
        assert.equal(order.orderNumber, String(Number(taken) + 1))
    } finally {
        Order.create = realCreate
        if (!blocker.finished) await blocker.rollback()
        await removeOrders(ids)
        await customer.destroy()
    }
})

dbTest('manual order: two at the same time get different order numbers', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const customer = await Customer.create({ name: 'DB test', email: `race-${s}@example.com` })
    const results = await Promise.allSettled([1, 2].map(() =>
        createManualOrder({ customerId: customer.id, items: [{ title: 'Box', price: '10', quantity: 1 }] }, null)))
    try {
        for (const result of results) assert.equal(result.status, 'fulfilled', `${result.reason?.name} ${JSON.stringify(result.reason?.fields)} ${result.reason?.parent?.detail}`)
        const [a, b] = results.map((result) => result.value)
        assert.match(a.orderNumber, /^\d+$/)
        assert.notEqual(a.orderNumber, b.orderNumber)
    } finally {
        await removeOrders(results.map((result) => result.value?.id))
        await customer.destroy()
    }
})

dbTest('guest checkout paid with a registered email: order, customer, invoice and shipment carry no user', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const email = `reg-${s}@example.com`
    const user = await User.create({ email, password: 'x', name: 'Reg', surname: 'User' })
    const carrier = await Carrier.create({ name: `DB test carrier ${s}` })
    const order = await pendingCheckout(s, email, carrier.id)
    let paid
    try {
        const status = await confirmOrderPayment({ id: order.stripePaymentIntentId, amount: 12000, currency: 'usd', status: 'succeeded' })
        assert.equal(status, 'paid')
        paid = await Order.findByPk(order.id)
        assert.equal(paid.isPaid, true)
        assert.equal(paid.userId, null)
        assert.equal(paid.closure, 'open')
        assert.match(paid.orderNumber, /^\d+$/)
        const customer = await Customer.findByPk(paid.customerId)
        assert.equal(customer.userId, null)
        assert.equal(customer.email, email)
        assert.equal((await Invoice.findByPk(paid.invoiceId)).userId, null)
        assert.equal((await Shipment.findByPk(paid.shipmentId)).userId, null)
        assert.equal(await InvoiceLineItems.count({ where: { invoiceId: paid.invoiceId } }), 2, 'item + freight')
        assert.equal(await Transaction.count({ where: { orderId: order.id } }), 1)
    } finally {
        await removeOrders([order.id])
        if (paid?.customerId) await Customer.destroy({ where: { id: paid.customerId } })
        await carrier.destroy()
        await user.destroy()
    }
})

dbTest('paid amount mismatch: On Hold, flagged, not paid, one alert, and neither the sweep nor a new checkout removes it', async (t) => {
    await ensureOrderStatuses(t)
    const s = unique()
    const email = `mismatch-${s}@example.com`
    const carrier = await Carrier.create({ name: `DB test carrier ${s}` })
    const order = await pendingCheckout(s, email, carrier.id)
    const intent = { id: order.stripePaymentIntentId, amount: 9900, currency: 'usd', status: 'succeeded' }
    const alerts = () => sent.filter((mail) => /mismatch/i.test(mail.subject)).length
    let held
    try {
        assert.equal(await confirmOrderPayment(intent), 'amount_mismatch')
        held = await Order.unscoped().findByPk(order.id)
        assert.equal(held.isPaid, false)
        assert.equal(held.orderstatusId, 4)
        assert.equal(held.closure, 'open')
        assert.equal(held.invoiceId, null)
        assert.deepEqual(
            { ...held.extra_informations.paymentMismatch, at: undefined },
            { paidCents: 9900, expectedCents: 12000, paymentIntentId: intent.id, at: undefined }
        )
        assert.equal(alerts(), 1)
        assert.equal(await Transaction.count({ where: { orderId: order.id } }), 0)

        assert.equal(await confirmOrderPayment(intent), 'amount_mismatch')
        assert.equal(alerts(), 1, 'a second call does not alert again')

        // Old enough for the sweep to discard it, if it were still pending.
        await db.query(`UPDATE "order" SET created_at = NOW() - INTERVAL '1 day' WHERE id = :id`, { replacements: { id: order.id } })
        fakeStripe.intent = { status: 'canceled', client_secret: 'secret' }
        stripeCalls.length = 0
        await sweepPendingOrders()
        // A checkout that hands this order's session back must not discard it either.
        const contact = {
            billing: { firstname: 'Jane', lastname: 'Doe', email, firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' },
            recipient: { name: 'Jane Doe', firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' },
        }
        await assert.rejects(
            () => createCheckoutSession({ ...contact, items: [], session: { paymentIntentId: intent.id, clientSecret: 'secret' } }, null),
            (err) => err.statusCode === 409
        )
        assert.deepEqual(stripeCalls.filter(([call]) => call === 'cancel'), [])
        const still = await Order.unscoped().findByPk(order.id)
        assert.ok(still, 'not deleted')
        assert.equal(await OrderItem.count({ where: { orderId: order.id } }), 1)
    } finally {
        fakeStripe.intent = null
        await removeOrders([order.id])
        if (held?.customerId) await Customer.destroy({ where: { id: held.customerId } })
        await carrier.destroy()
    }
})

dbTest('logout through the real router revokes an access token issued before it', async () => {
    const app = require('../app')
    const s = unique()
    const user = await User.create({ email: `logout-${s}@example.com`, password: 'x', name: 'Out', surname: 'User', isActive: true })
    // Issued a minute ago: the cut-off compares whole seconds (see requireAuth).
    const token = jwt.sign({ id: user.id, email: user.email, iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { expiresIn: '1h' })
    const server = app.listen(0)
    const url = (path) => `http://127.0.0.1:${server.address().port}/api${path}`
    const headers = { Cookie: `accessToken=${token}` }
    try {
        assert.equal((await fetch(url('/shippingprofiles'), { headers })).status, 200)
        assert.equal((await fetch(url('/auth/logout'), { method: 'POST', headers })).status, 200)
        assert.ok((await user.reload()).tokensValidAfter)
        assert.equal((await fetch(url('/shippingprofiles'), { headers })).status, 401)
    } finally {
        server.close()
        await user.destroy()
    }
})

test.after(async () => {
    if (process.env.NODE_ENV === 'test' && (await db.didSync)) await removeSeededStatuses()
    await db.close()
})
