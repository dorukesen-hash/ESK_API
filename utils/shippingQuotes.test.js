const test = require('node:test')
const dbTest = require('./dbTest')
const assert = require('node:assert/strict')
const db = require('../db')
const { ShippingQuote } = require('../db/models')
const { quoteKey, recordQuotes, isQuotedPrice, quotedCarrierName } = require('./shippingQuotes')

// Runs against the local database; the quote rows it writes are removed again.
dbTest('a carrier name counts only when a live quote for this cart named it', async () => {
    await db.didSync
    const items = [{ variantId: 999001, quantity: 2 }]
    await recordQuotes(items, '75243', [{ carrierName: 'Test Freight', priceTotal: 42.5 }])
    try {
        assert.equal(await isQuotedPrice(items, '75243', 42.5), true)
        assert.equal(await isQuotedPrice(items, '75243', 42.5, 'Test Freight'), true)
        assert.equal(await isQuotedPrice(items, '75243', 42.5, 'Other Carrier'), false)
        assert.equal(await isQuotedPrice(items, '75243', 42.5, ''), false)

        // Free shipping: the name alone has to match; anything else gets the fixed name.
        assert.equal(await quotedCarrierName(items, '75243', 'Test Freight', 0), 'Test Freight')
        assert.equal(await quotedCarrierName(items, '75243', 'Made Up', 0), 'Standard Shipping')
        assert.equal(await quotedCarrierName(items, '75243', undefined, 0), 'Standard Shipping')
        assert.equal(await quotedCarrierName(items, '89403', 'Test Freight', 0), 'Standard Shipping')
        // Paid shipping: the name must belong to the price that was paid.
        assert.equal(await quotedCarrierName(items, '75243', 'Test Freight', 10), 'Standard Shipping')
    } finally {
        await ShippingQuote.destroy({ where: { itemsHash: quoteKey(items, '75243') } })
    }
})

test('quotes are recorded only for the cart and ZIP they were priced for', async () => {
    const { ShippingQuote } = require('../db/models')
    const realCreate = ShippingQuote.bulkCreate
    const realDestroy = ShippingQuote.destroy
    let rows = []
    ShippingQuote.bulkCreate = async (created) => { rows = created }
    ShippingQuote.destroy = async () => 0
    try {
        const cart = [{ variantId: 737, quantity: 5 }]
        await recordQuotes(cart, '75243', [{ carrierName: 'Test Freight', priceTotal: 42.5 }])
        assert.deepEqual(rows.map((row) => row.itemsHash), [quoteKey(cart, '75243')])
    } finally {
        ShippingQuote.bulkCreate = realCreate
        ShippingQuote.destroy = realDestroy
    }
})

test.after(() => db.close())
