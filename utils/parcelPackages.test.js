const test = require('node:test')
const assert = require('node:assert/strict')
const { parcelPackages } = require('./parcelPackages')

const tool = { length: 12, width: 8, height: 6, weight: 3, quantity: 1 }

test('a small light item ships as one box', () => {
    assert.deepEqual(parcelPackages([tool]), [{ length: 12, width: 8, height: 6, weight: 3 }])
})

test('one box per unit', () => {
    assert.equal(parcelPackages([{ ...tool, quantity: 5 }]).length, 5)
})

test('too many boxes, an overweight box or an oversize box goes freight', () => {
    assert.equal(parcelPackages([{ ...tool, quantity: 21 }]), null)
    assert.equal(parcelPackages([{ ...tool, weight: 151 }]), null)
    assert.equal(parcelPackages([{ ...tool, length: 60, width: 30, height: 30 }]), null)
})

test('missing dimensions never produce a UPS quote', () => {
    assert.equal(parcelPackages([{ ...tool, weight: null }]), null)
    assert.equal(parcelPackages([]), null)
})
