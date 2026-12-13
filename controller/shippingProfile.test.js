const test = require('node:test')
const assert = require('node:assert/strict')
const { pickEditableFields, ownershipWhere } = require('./shippingProfile')

test('pickEditableFields drops id/userId and unknown keys, keeps real columns', () => {
  const picked = pickEditableFields({ id: 9, userId: 99, firstline: '1 Main St', city: 'Dallas', hacked: true })
  assert.deepEqual(picked, { firstline: '1 Main St', city: 'Dallas' })
})

test('ownershipWhere scopes a customer to their own rows', () => {
  assert.deepEqual(ownershipWhere(5, 7, false), { id: 5, userId: 7 })
})

test('ownershipWhere lets an admin reach any row', () => {
  assert.deepEqual(ownershipWhere(5, 7, true), { id: 5 })
})
