const models = require('../db/models')
const { resolveOrderPricing } = require('../utils/pricing')
const { FREE_SHIPPING_THRESHOLD, qualifiesForFreeShipping } = require('../utils/shippingRules')

const round2 = (value) => Math.round(Number(value) * 100) / 100

// What this cart costs for this shopper, computed exactly the way the
// payment intent and the order are - quantity tiers, per-customer prices,
// blanket discount and discount code included. The storefront displays
// these numbers instead of doing its own price math.
const quoteCart = async (data, reqUser) => {
    const { items, discountCode } = data || {}
    const user = reqUser?.id ? await models.User.findByPk(reqUser.id) : null
    const result = await resolveOrderPricing({ items, user, discountCode, models, unpricedAsUnavailable: true })

    return {
        lines: result.lines.map((line) => ({
            variantId: line.variantId,
            quantity: line.quantity,
            unitPrice: round2(line.unitPrice),
            lineTotal: round2(line.lineTotal),
            // The storefront uses these to warn before checkout; the payment
            // intent enforces them.
            minQuantity: line.minQuantity,
            available: line.available,
            stock: line.stock,
        })),
        itemsSubtotal: round2(result.itemsSubtotal),
        discountCode: result.appliedDiscountCode ? result.appliedDiscountCode.code : null,
        discountAmount: round2(result.itemsSubtotal - result.subtotal),
        subtotal: round2(result.subtotal),
        freeShipping: qualifiesForFreeShipping(result.subtotal),
        freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
    }
}

module.exports = { quoteCart }
