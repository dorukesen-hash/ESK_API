const test = require('node:test')
const assert = require('node:assert/strict')
const { hashItems, quoteKey, validPriceCents } = require('./shippingQuotes')
const { assertValidItems } = require('./paymentVerification')

const items = [{ id: 737, quantity: 5 }, { id: 12, quantity: 1 }]
const is400 = (message) => (error) => error.statusCode === 400 && (!message || error.message === message)

test('hashItems ignores key naming and line order, but not quantities', () => {
    const shippingShape = [{ variantId: 12, quantity: 1 }, { variantId: 737, quantity: 5 }]
    assert.equal(hashItems(items), hashItems(shippingShape))
    assert.notEqual(hashItems(items), hashItems([{ id: 737, quantity: 6 }, { id: 12, quantity: 1 }]))
})

test('validPriceCents rejects negative and non-numeric prices', () => {
    assert.equal(validPriceCents('24.77'), 2477)
    assert.equal(validPriceCents(0), 0)
    assert.equal(validPriceCents(-5), null)
    assert.equal(validPriceCents('abc'), null)
})

test('assertValidItems rejects empty carts and negative, zero or fractional quantities', () => {
    assert.doesNotThrow(() => assertValidItems(items))
    assert.throws(() => assertValidItems([]), is400('Cart is empty.'))
    for (const quantity of [-1, 0, 1.5, 'x']) {
        assert.throws(() => assertValidItems([{ id: 1, quantity }]), is400('Invalid item quantity.'))
    }
})

test('a shipping quote is tied to the destination ZIP as well as the cart', () => {
    assert.equal(quoteKey(items, '75243'), quoteKey(items, '75243-1234'))
    assert.notEqual(quoteKey(items, '75243'), quoteKey(items, '89403'))
    assert.notEqual(quoteKey(items, '75243'), quoteKey([{ id: 737, quantity: 6 }], '75243'))
})
