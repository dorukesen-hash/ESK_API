const test = require('node:test')
const assert = require('node:assert/strict')
const db = require('../db')
const { ShippingQuote } = require('../db/models')
const { hashItems, quoteKey, recordQuotes, isQuotedPrice, quotedCarrierName } = require('./shippingQuotes')

// Runs against the local database; the quote rows it writes are removed again.
test('a carrier name counts only when a live quote for this cart named it', async () => {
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
        // Old storefront: no ZIP, the cart alone is checked.
        assert.equal(await quotedCarrierName(items, null, ' Test Freight ', 42.5), 'Test Freight')
    } finally {
        await ShippingQuote.destroy({ where: { itemsHash: [quoteKey(items, '75243'), hashItems(items)] } })
    }
})

test.after(() => db.close())
