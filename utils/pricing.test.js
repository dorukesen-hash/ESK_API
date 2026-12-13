const test = require('node:test')
const assert = require('node:assert/strict')
const { assertPurchasable } = require('./pricing')

const line = { variantId: 1, sku: 'CC40', quantity: 2, minQuantity: 2, available: true }

test('a line at its minimum quantity passes', () => {
    assert.doesNotThrow(() => assertPurchasable([line]))
})

test('below the minimum order quantity is refused', () => {
    assert.throws(() => assertPurchasable([{ ...line, quantity: 1 }]), /minimum order quantity of 2/)
})

test('a "Not Available" item is refused', () => {
    assert.throws(() => assertPurchasable([{ ...line, available: false }]), /not available/)
})

const { resolveTierPrice, resolveVariantPrice } = require('./pricing')

const variant = { id: 1, one_four_units: 94, five_nine_units: 91, ten_plus_units: 88, pallet_pricing: 70, units_per_pallet: 48 }

test('tier price follows quantity, and a full pallet gets the pallet price automatically', () => {
    assert.equal(resolveTierPrice(variant, 4), 94)
    assert.equal(resolveTierPrice(variant, 5), 91)
    assert.equal(resolveTierPrice(variant, 47), 88)
    assert.equal(resolveTierPrice(variant, 48), 70)
    assert.equal(resolveTierPrice(variant, 100), 70)
})

test('no pallet price or no pallet size means the 10+ price keeps applying', () => {
    assert.equal(resolveTierPrice({ ...variant, pallet_pricing: null }, 48), 88)
    assert.equal(resolveTierPrice({ ...variant, units_per_pallet: null }, 48), 88)
})

test('guests pay the tier price', async () => {
    assert.equal(await resolveVariantPrice(variant, 5, null), 91)
})

test('stock: only what is left can be ordered; untracked and back-order items have no limit', () => {
    const line = { variantId: 1, sku: 'CC40', quantity: 5, minQuantity: 1, available: true }
    assert.throws(() => assertPurchasable([{ ...line, stock: 3 }]), /Only 3 of CC40 left/)
    assert.doesNotThrow(() => assertPurchasable([{ ...line, stock: 5 }]))
    assert.doesNotThrow(() => assertPurchasable([{ ...line, stock: null }]))
})

const { resolveOrderPricing, isPastLastDay } = require('./pricing')

const pricingModels = (variant) => ({
    Variant: { findByPk: async () => variant },
    DiscountCode: { findOne: async () => ({ id: 1, code: 'SAVE10', isActive: true, type: 'percent', value: 10 }) },
})
const refusedNaming = (sku) => (error) => error.statusCode === 400 && error.message.includes(sku)

test('a variant with a blank price tier is refused by name, discount code or not', async () => {
    const blank = { id: 7, sku: 'CC99', one_four_units: null, five_nine_units: 91, ten_plus_units: 88 }
    const items = [{ variantId: 7, quantity: 1 }]
    await assert.rejects(() => resolveOrderPricing({ items, user: null, discountCode: 'SAVE10', models: pricingModels(blank) }), refusedNaming('CC99'))
    await assert.rejects(() => resolveOrderPricing({ items, user: null, models: pricingModels({ ...blank, one_four_units: 0 }) }), refusedNaming('CC99'))
})

test('the cart quote reports an unpriced line as unavailable instead of failing', async () => {
    const blank = { id: 7, sku: 'CC99', one_four_units: null }
    const result = await resolveOrderPricing({ items: [{ variantId: 7, quantity: 1 }], user: null, models: pricingModels(blank), unpricedAsUnavailable: true })
    assert.equal(result.lines[0].available, false)
    assert.equal(result.subtotal, 0)
})

test('a discount code lasts through the end of its last day in the shop time zone', () => {
    const until = new Date('2026-06-15T00:00:00Z')
    assert.equal(isPastLastDay(until, new Date('2026-06-15T23:00:00Z')), false) // 6 pm in Chicago
    assert.equal(isPastLastDay(until, new Date('2026-06-16T04:59:00Z')), false) // 11:59 pm
    assert.equal(isPastLastDay(until, new Date('2026-06-16T05:00:00Z')), true) // midnight
})
