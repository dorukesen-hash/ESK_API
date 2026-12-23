const test = require('node:test')
const assert = require('node:assert/strict')

process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder'
const { cleanContact, totalsOf, isIntentGone } = require('./checkoutController')

const billing = { firstname: 'Jane', lastname: 'Doe', email: ' Jane@Example.com ', phone: '555', firstline: '1 Main', city: 'Dallas', state: 'tx', zip: '75243' }
const recipient = { name: 'Jane Doe', firstline: '1 Main', city: 'Dallas', state: 'tx', zip: '75243' }
const is400 = (error) => error.statusCode === 400

test('cleanContact normalises email and state, and fills the recipient contact from billing', () => {
    const result = cleanContact(billing, recipient)
    assert.equal(result.billing.email, 'jane@example.com')
    assert.equal(result.recipient.state, 'TX')
    assert.equal(result.recipient.email, 'jane@example.com')
    assert.equal(result.recipient.phone, '555')
})

test('cleanContact refuses a missing name, bad email, bad state or bad ZIP', () => {
    assert.throws(() => cleanContact({ ...billing, lastname: '' }, recipient), is400)
    assert.throws(() => cleanContact({ ...billing, email: 'nope' }, recipient), is400)
    assert.throws(() => cleanContact(billing, { ...recipient, state: 'Texas' }), is400)
    assert.throws(() => cleanContact(billing, { ...recipient, zip: '7524' }), is400)
    assert.throws(() => cleanContact(undefined, undefined), is400)
})

test('totalsOf splits the charged amount into goods and shipping', () => {
    assert.deepEqual(totalsOf({ price: '555.00', shippingCharges: '100.00', discountAmount: null }, ['455.00']),
        { itemsSubtotal: 455, subtotal: 455, discountAmount: 0, shipping: 100, total: 555 })
})

test('totalsOf reports itemsSubtotal: the item lines before any discount code, as the quote does', () => {
    // List $100, account price 20% off = $80 line; a 30%-off code on list price wins: $70 charged.
    const totals = totalsOf({ price: '70.00', shippingCharges: '0.00', discountAmount: '30.00' }, ['80.00'])
    assert.equal(totals.itemsSubtotal, 80)
    assert.equal(totals.subtotal, 70)
    assert.equal(totals.discountAmount, 30)
    assert.equal(totalsOf({ price: '10', shippingCharges: '0' }, [3.333, 6.667]).itemsSubtotal, 10)
})

test('isIntentGone is true only when Stripe says the PaymentIntent does not exist', () => {
    assert.equal(isIntentGone({ code: 'resource_missing', statusCode: 404 }), true)
    assert.equal(isIntentGone({ statusCode: 404 }), true)
    assert.equal(isIntentGone({ type: 'StripeConnectionError' }), false)
    assert.equal(isIntentGone({ code: 'payment_intent_unexpected_state', statusCode: 400 }), false)
    assert.equal(isIntentGone({ statusCode: 500 }), false)
    assert.equal(isIntentGone(undefined), false)
})
