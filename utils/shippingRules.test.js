const { test } = require('node:test')
const assert = require('node:assert/strict')
const { FREE_SHIPPING_THRESHOLD, qualifiesForFreeShipping } = require('./shippingRules')

test('orders reaching the threshold ship free', () => {
    assert.equal(FREE_SHIPPING_THRESHOLD, 1000)
    assert.equal(qualifiesForFreeShipping(1000), true)
    assert.equal(qualifiesForFreeShipping('1024.00'), true)
})

test('orders below the threshold, or with an unusable total, do not', () => {
    assert.equal(qualifiesForFreeShipping(999.99), false)
    assert.equal(qualifiesForFreeShipping(0), false)
    assert.equal(qualifiesForFreeShipping(undefined), false)
    assert.equal(qualifiesForFreeShipping('abc'), false)
})
