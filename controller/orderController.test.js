const test = require('node:test')
const assert = require('node:assert/strict')
const { Op } = require('sequelize')
const { normalizeGuestLookupEmail, buildGuestLookupWhere, stockMoveForStatusChange } = require('./orderController')

test('stockMoveForStatusChange: cancel restocks, re-open takes, refund never moves stock', () => {
  assert.equal(stockMoveForStatusChange(1, 5), 'release')
  assert.equal(stockMoveForStatusChange(5, 2), 'take')
  assert.equal(stockMoveForStatusChange(6, 5), null)
  assert.equal(stockMoveForStatusChange(5, 6), null)
  assert.equal(stockMoveForStatusChange(5, 5), null)
  assert.equal(stockMoveForStatusChange(1, 3), null)
})

test('normalizeGuestLookupEmail: trims and lowercases', () => {
  assert.equal(normalizeGuestLookupEmail('  Jane@Example.COM  '), 'jane@example.com')
})

test('normalizeGuestLookupEmail: throws a 400-shaped error on an empty string', () => {
  assert.throws(() => normalizeGuestLookupEmail(''), (error) => {
    assert.equal(error.statusCode, 400)
    assert.equal(error.isOperational, true)
    assert.equal(error.status, 'fail')
    return true
  })
})

test('normalizeGuestLookupEmail: throws the same way on undefined', () => {
  assert.throws(() => normalizeGuestLookupEmail(undefined), (error) => {
    assert.equal(error.statusCode, 400)
    return true
  })
})

test('normalizeGuestLookupEmail: whitespace-only input throws too', () => {
  assert.throws(() => normalizeGuestLookupEmail('   '), (error) => {
    assert.equal(error.statusCode, 400)
    return true
  })
})

// This is the single clause standing between the guest lookup endpoint and
// full order enumeration (anyone able to read every order by cycling
// orderNumber, or by pairing a guessed orderNumber with a random email and
// getting someone else's order back). Pulled out as a pure function so that
// guarantee has a regression test that needs no database - a `[Op.and]: [...]`
// silently "simplified" to `[Op.or]`, or an orderNumber branch that
// short-circuits the email check, fails this test immediately.
test('buildGuestLookupWhere: email alone is refused - it used to return every order under that email', () => {
  assert.throws(() => buildGuestLookupWhere({ email: 'Jane@Example.com' }), (error) => {
    assert.equal(error.statusCode, 400)
    assert.equal(error.isOperational, true)
    return true
  })
})

test('buildGuestLookupWhere: email + orderNumber are ANDed together, not ORed - a wrong-email guess can never pair with a real orderNumber to return someone else\'s order', () => {
  const where = buildGuestLookupWhere({ email: 'jane@example.com', orderNumber: '1001' })
  assert.ok(Op.and in where)
  assert.ok(!(Op.or in where))
  assert.equal(where[Op.and].length, 2)
  assert.deepEqual(where[Op.and][1], { orderNumber: '1001' })
})

test('buildGuestLookupWhere: orderNumber is coerced to a trimmed string, not passed through as whatever the query string produced', () => {
  const where = buildGuestLookupWhere({ email: 'jane@example.com', orderNumber: '  1001  ' })
  assert.deepEqual(where[Op.and][1], { orderNumber: '1001' })
})

test('buildGuestLookupWhere: a blank orderNumber is refused the same way', () => {
  assert.throws(() => buildGuestLookupWhere({ email: 'jane@example.com', orderNumber: '   ' }), (error) => {
    assert.equal(error.statusCode, 400)
    return true
  })
})

test('orderEmailTotals: shipping is counted once - order.price already includes it', () => {
  const { orderEmailTotals } = require('./orderController')
  assert.deepEqual(orderEmailTotals('555.00', 100), { subtotal: '455.00', shipping: '100.00', price: '555.00' })
  assert.deepEqual(orderEmailTotals(455, null), { subtotal: '455.00', shipping: '0.00', price: '455.00' })
})

// Regression: the Invoice -> InvoiceLineItems include used an alias the
// association never defined, so every admin order detail request threw
// SequelizeEagerLoadingError (500) before reaching the database.
test('getSingleOrder builds a valid query (no eager-loading alias error)', async () => {
  const { getSingleOrder } = require('./orderController')
  const db = require('../db')
  await db.didSync
  await assert.doesNotReject(
    () => getSingleOrder(-1).catch((err) => {
      // attachRefundTotals(null) may fail for a missing order - only the
      // eager-loading error is what this test guards against.
      if (err.name === 'SequelizeEagerLoadingError') throw err
    })
  )
})

// Regression: line items were created with `invoice_id`, which is the column
// name, not the model attribute (`invoiceId`) - Sequelize dropped it and the
// insert failed the NOT NULL constraint, so no invoice ever had line items.
test('InvoiceLineItems exposes the invoiceId attribute used by confirmOrderPayment', () => {
  const { InvoiceLineItems } = require('../db/models')
  assert.ok(InvoiceLineItems.rawAttributes.invoiceId)
  assert.equal(InvoiceLineItems.rawAttributes.invoice_id, undefined)
})

test('itemRefundAmount: the order discount is taken off the refund in proportion', () => {
  const { itemRefundAmount } = require('./orderController')
  const item = { price: '100.00', quantity: 4 }
  assert.equal(itemRefundAmount(item, 1, 200, 20), 22.5)
  assert.equal(itemRefundAmount(item, 4, 200, null), 100)
  assert.equal(itemRefundAmount({ price: 10, quantity: 3 }, 1, 10, 0), 3.33)
  assert.equal(itemRefundAmount(item, 1, 0, 20), 25)
  assert.equal(itemRefundAmount(item, 1, 200, 500), 0)
})

test('stockMovesForItemEdit: only the quantity difference per variant moves', () => {
  const { stockMovesForItemEdit } = require('./orderController')
  const before = [{ variant_id: 1, quantity: 5 }, { variant_id: 2, quantity: 2 }, { variant_id: 3, quantity: 1 }, { variant_id: null, quantity: 9 }]
  const after = [{ variant_id: 1, quantity: 3 }, { variant_id: 2, quantity: 2 }, { variant_id: 4, quantity: 6 }]
  assert.deepEqual(stockMovesForItemEdit(before, after), {
    take: [{ variantId: 4, quantity: 6 }],
    release: [{ variantId: 1, quantity: 2 }, { variantId: 3, quantity: 1 }],
  })
})
