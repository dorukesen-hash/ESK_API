const test = require('node:test')
const assert = require('node:assert/strict')
const { hashItems, quoteKey, validPriceCents } = require('./shippingQuotes')
const { assertValidItems, verifyPaymentForOrder } = require('./paymentVerification')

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

test('a succeeded intent whose metadata matches the cart is accepted as paid', () => {
    const paymentIntent = { status: 'succeeded', currency: 'usd', amount: 48000, metadata: { itemsHash: hashItems(items), shippingPrice: '25.00' } }
    assert.deepEqual(verifyPaymentForOrder({ paymentIntent, items, subtotal: 455 }), { amount: 480, shippingPrice: 25, isPaid: true })
})

test('an intent paid for a different cart is rejected', () => {
    const cheap = [{ id: 737, quantity: 1 }]
    const paymentIntent = { status: 'succeeded', currency: 'usd', amount: 9400, metadata: { itemsHash: hashItems(cheap), shippingPrice: '0.00' } }
    assert.throws(() => verifyPaymentForOrder({ paymentIntent, items, subtotal: 455 }), is400('Order items do not match the payment.'))
})

test('an unpaid intent is rejected; a processing one is accepted as not-yet-paid', () => {
    const metadata = { itemsHash: hashItems(items), shippingPrice: '0.00' }
    assert.throws(
        () => verifyPaymentForOrder({ paymentIntent: { status: 'requires_payment_method', currency: 'usd', amount: 45500, metadata }, items, subtotal: 455 }),
        is400('Payment has not been completed.')
    )
    assert.equal(verifyPaymentForOrder({ paymentIntent: { status: 'processing', currency: 'usd', amount: 45500, metadata }, items, subtotal: 455 }).isPaid, false)
})

test('legacy intent without metadata must at least cover the server subtotal', () => {
    assert.throws(
        () => verifyPaymentForOrder({ paymentIntent: { status: 'succeeded', currency: 'usd', amount: 100, metadata: {} }, items, subtotal: 455 }),
        is400('Payment amount does not cover the order.')
    )
    const ok = verifyPaymentForOrder({ paymentIntent: { status: 'succeeded', currency: 'usd', amount: 48000, metadata: {} }, items, subtotal: 455, fallbackShippingPrice: -10 })
    assert.deepEqual(ok, { amount: 480, shippingPrice: 0, isPaid: true })
})

test('a shipping quote is tied to the destination ZIP as well as the cart', () => {
    assert.equal(quoteKey(items, '75243'), quoteKey(items, '75243-1234'))
    assert.notEqual(quoteKey(items, '75243'), quoteKey(items, '89403'))
    assert.notEqual(quoteKey(items, '75243'), quoteKey([{ id: 737, quantity: 6 }], '75243'))
})

test('an intent in another currency is rejected', () => {
    const paymentIntent = { status: 'succeeded', currency: 'jpy', amount: 48000, metadata: { itemsHash: hashItems(items), shippingPrice: '25.00' } }
    assert.throws(() => verifyPaymentForOrder({ paymentIntent, items, subtotal: 455 }), is400())
})
