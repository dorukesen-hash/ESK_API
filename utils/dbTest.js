const test = require('node:test')
const db = require('../db')

// A test that needs a real database. It runs only with NODE_ENV=test (CI's
// throwaway Postgres) and a database that synced; anywhere else it is
// skipped, so `npm run test:offline` stays green and a stray `npm test`
// against .env never writes test rows to a real database.
const dbTest = (name, fn) => test(name, async (t) => {
    if (process.env.NODE_ENV !== 'test' || !(await db.didSync)) {
        t.skip('needs the test database (NODE_ENV=test, reachable DATABASE_URL)')
        return
    }
    return fn(t)
})

// Nothing seeds the orderstatus table: on a freshly synced database it is
// empty, and every order insert fails its foreign key. The ids are the ones
// orderController hard-codes. Only rows this helper inserted are removed again.
const ORDER_STATUSES = ['Pending', 'In Progress', 'Completed', 'On Hold', 'Cancelled', 'Refunded']
const seededStatusIds = []
const ensureOrderStatuses = async (t) => {
    const { OrderStatus } = require('../db/models')
    t?.diagnostic(`orderstatus rows before seeding: ${await OrderStatus.count()}`)
    for (const [index, name] of ORDER_STATUSES.entries()) {
        const [, created] = await OrderStatus.findOrCreate({ where: { id: index + 1 }, defaults: { name } })
        if (created) seededStatusIds.push(index + 1)
    }
}
const removeSeededStatuses = async () => {
    const { OrderStatus } = require('../db/models')
    if (seededStatusIds.length > 0) await OrderStatus.destroy({ where: { id: seededStatusIds.splice(0) } })
}

// Deletes orders and every row written for them, children first.
const removeOrders = async (ids) => {
    const { Order, OrderItem, Invoice, InvoiceLineItems, Transaction, DiscountCodeRedemption, Shipment } = require('../db/models')
    const Billing = require('../db/models/billing')
    const orders = await Order.unscoped().findAll({ where: { id: ids.filter(Boolean) }, paranoid: false })
    for (const order of orders) {
        await Transaction.destroy({ where: { orderId: order.id } })
        await DiscountCodeRedemption.destroy({ where: { orderId: order.id } })
        await OrderItem.destroy({ where: { orderId: order.id }, force: true })
        await order.destroy({ force: true })
        if (order.invoiceId) {
            await InvoiceLineItems.destroy({ where: { invoiceId: order.invoiceId } })
            await Invoice.destroy({ where: { id: order.invoiceId } })
        }
        if (order.shipmentId) await Shipment.destroy({ where: { id: order.shipmentId } })
        if (order.billingId) await Billing.destroy({ where: { id: order.billingId } })
    }
}

let counter = 0
const unique = () => `${Date.now()}${process.pid}${(counter += 1)}`

module.exports = dbTest
Object.assign(module.exports, { ensureOrderStatuses, removeSeededStatuses, removeOrders, unique })
