const test = require('node:test')
const assert = require('node:assert/strict')

// Module-level helpers are destructured at require time, so they are replaced
// in the require cache before orderController is loaded. Nothing here talks
// to a database, Stripe or a mail server.
const stubModule = (path, exports) => {
    const file = require.resolve(path)
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
const sent = []
const auditLog = []
const stockMoves = []
stubModule('../utils/sendEmail', async (options) => { sent.push(options) })
stubModule('./orderAuditController', { logOrderChange: async (entry) => { auditLog.push(entry) }, getOrderAuditLog: async () => [] })
stubModule('../utils/stock', {
    reserveStock: async () => {},
    releaseStock: async () => {},
    takeStock: async (lines, transaction) => { stockMoves.push({ lines, transaction }) },
})

const stripeCalls = []
const fakeStripe = { paymentIntents: {
    retrieve: async (id) => { stripeCalls.push(['retrieve', id]); return fakeStripe.intent },
    cancel: async (id) => { stripeCalls.push(['cancel', id]); return {} },
} }
stubModule('stripe', () => fakeStripe)

const db = require('../db')
const models = require('../db/models')
const { Order, User, Customer, Shipment, DiscountCodeRedemption, Transaction, Invoice, OrderItem, InvoiceLineItems } = models
const Billing = require('../db/models/billing')
const { resolveOrderOwner, confirmOrderPayment } = require('./orderController')

const fakeTransaction = { LOCK: { UPDATE: 'UPDATE' } }

const registered = { id: 7, email: 'reg@example.com', password: 'hash' }
const billing = { firstname: 'Jane', lastname: 'Doe', email: 'reg@example.com', phone: '555', firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' }

// Customer rows held in memory; findOne matches every key of `where` exactly.
const stubPeople = () => {
    const customers = [{ id: 70, userId: 7, email: 'reg@example.com' }]
    const created = { users: [], customers: [] }
    User.findOne = async ({ where }) => (where.id === registered.id || where.email === registered.email ? registered : null)
    User.findByPk = async (id) => (id === registered.id ? registered : null)
    User.create = async (row) => { created.users.push(row); return { id: 99, ...row } }
    Customer.findOne = async ({ where }) => customers.find((c) => Object.entries(where).every(([k, v]) => c[k] === v)) || null
    Customer.create = async (row) => {
        const customer = { id: 100 + created.customers.length, userId: null, ...row }
        created.customers.push(customer)
        customers.push(customer)
        return customer
    }
    return created
}

test.before(async () => { await db.didSync })

test('guest checkout with a registered email is not linked to that account', async () => {
    const created = stubPeople()
    const owner = await resolveOrderOwner(null, billing)
    assert.equal(owner.foundUser, null)
    assert.equal(owner.myCustomer.userId, null)
    assert.equal(owner.myCustomer.email, 'reg@example.com')
    assert.equal(created.users.length, 0, 'a guest checkout creates no account')
})

test('logged-in checkout is linked to the logged-in user', async () => {
    stubPeople()
    const owner = await resolveOrderOwner({ id: 7 }, { ...billing, email: 'other@example.com' })
    assert.equal(owner.foundUser.id, 7)
    assert.equal(owner.myCustomer.id, 70)
})

// A pending checkout row as POST /checkout/sessions writes it.
const pendingOrder = (overrides = {}) => ({
    id: 5, userId: null, customerId: null, price: '120.00', shippingCharges: '20.00', email: 'reg@example.com',
    closure: 'pending_payment', isPaid: false, stripePaymentIntentId: 'pi_1', orderstatusId: 1,
    extra_informations: { checkout: { billing, carrierId: 1, totalDeci: 0, totalWeight: 0 } },
    saved: 0,
    async save() { this.saved += 1 },
    ...overrides,
})

const stubCheckoutRows = (order) => {
    Order.unscoped = () => ({
        findOne: async ({ where }) => (where.closure && where.closure !== order.closure ? null : order),
    })
    db.transaction = async (fn) => fn(fakeTransaction)
    db.query = async (sql) => (/MAX/.test(sql) ? [[{ last: '100010' }]] : [[]])
    Billing.create = async (row) => ({ id: 11, ...row })
    Billing.findByPk = async () => ({ id: 11, name: 'Jane Doe' })
    Shipment.create = async (row) => ({ id: 12, ...row })
    DiscountCodeRedemption.update = async () => [0]
    Transaction.create = async (row) => row
    Invoice.create = async (row) => ({ id: 13, ...row })
    OrderItem.findAll = async () => []
    InvoiceLineItems.bulkCreate = async () => []
}

test('confirmOrderPayment writes a guest order with userId null, even when the email has an account', async () => {
    stubPeople()
    const order = pendingOrder()
    stubCheckoutRows(order)
    const status = await confirmOrderPayment({ id: 'pi_1', amount: 12000, currency: 'usd', status: 'succeeded' })
    assert.equal(status, 'paid')
    assert.equal(order.isPaid, true)
    assert.equal(order.userId, null)
    assert.equal(order.email, 'reg@example.com')
    assert.notEqual(order.customerId, 70, 'not the registered user\'s customer row either')
})

test('confirmOrderPayment links a logged-in checkout to its user', async () => {
    stubPeople()
    const order = pendingOrder({ userId: 7 })
    stubCheckoutRows(order)
    assert.equal(await confirmOrderPayment({ id: 'pi_1', amount: 12000 }), 'paid')
    assert.equal(order.userId, 7)
    assert.equal(order.customerId, 70)
})

test('a paid amount that does not match: one alert, recorded on the order, never marked paid', async () => {
    stubPeople()
    sent.length = 0
    const order = pendingOrder()
    stubCheckoutRows(order)
    let transactions = 0
    Transaction.create = async () => { transactions += 1 }

    const intent = { id: 'pi_1', amount: 9900, currency: 'usd', status: 'succeeded' }
    assert.equal(await confirmOrderPayment(intent), 'amount_mismatch')

    assert.equal(order.isPaid, false)
    assert.equal(transactions, 0)
    assert.equal(order.closure, 'open', 'out of the hidden pending state, so the admin list shows it')
    assert.equal(order.orderstatusId, 4, 'On Hold')
    assert.equal(order.orderNumber, '100011')
    const flag = order.extra_informations.paymentMismatch
    assert.equal(flag.paidCents, 9900)
    assert.equal(flag.expectedCents, 12000)
    assert.equal(flag.paymentIntentId, 'pi_1')
    assert.ok(flag.at)

    assert.equal(sent.length, 1)
    assert.equal(sent[0].email, process.env.ORDER_NOTIFY_EMAIL)
    for (const part of ['100011', '120.00', '99.00', 'pi_1']) assert.ok(sent[0].message.includes(part), part)

    // The webhook retry, the status page and the sweep all land here again.
    assert.equal(await confirmOrderPayment(intent), 'amount_mismatch')
    assert.equal(sent.length, 1, 'the alert is sent once')
    assert.equal(order.extra_informations.paymentMismatch, flag)
    assert.equal(order.isPaid, false)
})

test('the pending-order sweep never deletes an order whose payment did not match', async () => {
    const { sweepPendingOrders } = require('./checkoutController')
    const flagged = pendingOrder({
        createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        extra_informations: { paymentMismatch: { paidCents: 9900, expectedCents: 12000 } },
    })
    let destroyed = 0
    Order.unscoped = () => ({ findAll: async () => [flagged], findOne: async () => flagged })
    flagged.destroy = async () => { destroyed += 1 }
    OrderItem.destroy = async () => { destroyed += 1 }
    OrderItem.findAll = async () => []
    models.CheckoutDraft.destroy = async () => 0
    db.transaction = async (fn) => fn(fakeTransaction)
    fakeStripe.intent = { id: 'pi_1', status: 'canceled' }
    stripeCalls.length = 0

    await sweepPendingOrders()

    assert.equal(destroyed, 0)
    assert.deepEqual(stripeCalls.filter(([call]) => call === 'cancel'), [])
})

// Records every write and the transaction it ran in.
const stubManualOrderRows = () => {
    const writes = []
    const record = (name, result) => async (...args) => {
        const options = args.find((a) => a && typeof a === 'object' && 'transaction' in a)
        writes.push({ name, transaction: options?.transaction })
        return typeof result === 'function' ? result(...args) : result
    }
    let transactionCount = 0
    db.transaction = async (fn) => { transactionCount += 1; return fn({ ...fakeTransaction, n: transactionCount }) }
    db.query = async (sql, options) => {
        writes.push({ name: /pg_advisory_xact_lock/.test(sql) ? 'lock' : /MAX/.test(sql) ? 'max' : sql, transaction: options?.transaction })
        return /MAX/.test(sql) ? [[{ last: '100010' }]] : [[]]
    }
    Customer.findByPk = async () => ({ id: 70, userId: 7, name: 'Reg', email: 'reg@example.com', phone: '' })
    User.findByPk = async () => registered
    Billing.create = record('billing', { id: 11, name: 'Reg' })
    models.Carrier.findOrCreate = record('carrier', [{ id: 1 }])
    models.Variant.findAll = async () => []
    models.Variant.findOne = async () => null
    Shipment.create = record('shipment', { id: 12, totalPrice: 0 })
    OrderItem.create = record('orderItem', (row) => row)
    Invoice.create = record('invoice', { id: 13 })
    InvoiceLineItems.create = record('invoiceLine', {})
    return { writes, transactions: () => transactionCount }
}

const manualOrder = { customerId: 70, items: [{ title: 'Box', price: '10', quantity: 2, variantId: 3 }], isPaid: true }

test('manual order: one transaction under the order-number lock, retried on an order-number clash', async () => {
    const { createManualOrder } = require('./orderController')
    const { writes, transactions } = stubManualOrderRows()
    stockMoves.length = 0
    let attempts = 0
    Order.create = async (row, options) => {
        attempts += 1
        writes.push({ name: 'order', transaction: options?.transaction })
        if (attempts === 1) throw Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError', fields: { order_number: row.orderNumber } })
        return { id: 50, ...row, async save(options) { writes.push({ name: 'orderSave', transaction: options?.transaction }) } }
    }

    const order = await createManualOrder(manualOrder, 1)

    assert.equal(order.orderNumber, '100011')
    assert.equal(transactions(), 2, 'the clash rolls back and the whole order is written again')
    for (const write of writes) assert.ok(write.transaction, `${write.name} runs inside the transaction`)
    const names = writes.map((w) => w.name)
    assert.ok(names.indexOf('lock') < names.indexOf('max'), 'the number is read under the lock')
    assert.equal(writes[names.lastIndexOf('lock')].transaction, writes[names.lastIndexOf('max')].transaction)
    assert.ok(stockMoves.every((move) => move.transaction), 'stock moves in the same transaction')
})

test('manual order: any other failure is not retried', async () => {
    const { createManualOrder } = require('./orderController')
    const { transactions } = stubManualOrderRows()
    Order.create = async () => { throw new Error('boom') }
    await assert.rejects(() => createManualOrder(manualOrder, 1), /boom/)
    assert.equal(transactions(), 1)
})

const stubOrderEdit = () => {
    const updates = { order: [], billing: [] }
    Order.findByPk = async () => ({ id: 5, billingId: 11, extra_informations: { adminNote: 'old', paymentMismatch: { paidCents: 1 } } })
    Order.update = async (values, options) => { updates.order.push({ values, options }); return [1] }
    Billing.findByPk = async () => ({ id: 11, extra_informations: { email: 'old@example.com', kept: true } })
    Billing.update = async (values, options) => { updates.billing.push({ values, options }); return [1] }
    return updates
}

test('updateOrder merges the admin note into extra_informations instead of overwriting it', async () => {
    const { updateOrder } = require('./orderController')
    let updates = stubOrderEdit()
    await updateOrder(5, { adminNote: 'new' })
    assert.deepEqual(updates.order[0].values.extra_informations, { adminNote: 'new', paymentMismatch: { paidCents: 1 } })

    updates = stubOrderEdit()
    await updateOrder(5, { shippingAddress: { city: 'Austin' } })
    assert.deepEqual(updates.order[0].values.extra_informations, { adminNote: 'old', paymentMismatch: { paidCents: 1 } })
    assert.equal(updates.order[0].values.city, 'Austin')
})

test('updateOrder writes only shipping address fields to the order', async () => {
    const { updateOrder } = require('./orderController')
    const updates = stubOrderEdit()
    await updateOrder(5, { shippingAddress: { name: 'Jane', email: 'j@example.com', zip: '75001', price: '0.01', isPaid: true, orderstatusId: 4, userId: 3 } })
    const { extra_informations, ...written } = updates.order[0].values
    assert.deepEqual(written, { name: 'Jane', email: 'j@example.com', zip: '75001' })
})

test('updateOrder writes only address fields to the order\'s own billing row', async () => {
    const { updateOrder } = require('./orderController')
    const updates = stubOrderEdit()
    await updateOrder(5, { billingAddress: { id: 11, name: 'Jane', zip: '75001', userId: 3, createdAt: 'x', extra_informations: { email: 'new@example.com', evil: 1 } } })
    assert.deepEqual(updates.billing[0].values, { name: 'Jane', zip: '75001', extra_informations: { email: 'new@example.com', kept: true } })
    assert.deepEqual(updates.billing[0].options, { where: { id: 11 } })
})

test('updateOrder refuses a billing id that belongs to another order', async () => {
    const { updateOrder } = require('./orderController')
    const updates = stubOrderEdit()
    await assert.rejects(() => updateOrder(5, { billingAddress: { id: 12, name: 'Jane' } }), (err) => err.statusCode === 400)
    assert.equal(updates.billing.length, 0)
    assert.equal(updates.order.length, 0)
})

const stubDiscountCode = (counted) => {
    const calls = { update: [], redemptions: 0 }
    models.DiscountCode.findOne = async () => ({ id: 9, code: 'TEN', isActive: true, type: 'fixed', value: '5', maxUses: 1, timesUsed: 0 })
    models.DiscountCode.update = async (values, options) => { calls.update.push(options); return [counted] }
    models.DiscountCode.increment = async () => { throw new Error('the unconditional increment must not be used') }
    DiscountCodeRedemption.create = async () => { calls.redemptions += 1 }
    return calls
}

test('manual order: a discount code whose usage limit is reached is refused atomically', async () => {
    const { createManualOrder } = require('./orderController')
    stubManualOrderRows()
    let created = 0
    Order.create = async (row) => { created += 1; return { id: 50, ...row, async save() {} } }
    const calls = stubDiscountCode(0) // another order took the last use in the meantime

    await assert.rejects(() => createManualOrder({ ...manualOrder, discountCode: 'TEN' }, 1), (err) => err.statusCode === 400 && /usage limit/.test(err.message))
    assert.equal(calls.update.length, 1)
    assert.ok(calls.update[0].transaction, 'counted inside the order transaction')
    assert.equal(calls.redemptions, 0)
    assert.equal(created, 0)
})

test('manual order: a discount code with uses left is counted and applied', async () => {
    const { createManualOrder } = require('./orderController')
    stubManualOrderRows()
    Order.create = async (row) => ({ id: 50, ...row, async save() {} })
    const calls = stubDiscountCode(1)
    const order = await createManualOrder({ ...manualOrder, discountCode: 'TEN' }, 1)
    assert.equal(order.discountAmount, 5)
    assert.equal(calls.redemptions, 1)
})
