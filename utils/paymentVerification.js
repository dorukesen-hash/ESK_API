const AppError = require('./appError')
const { hashItems, toCents } = require('./shippingQuotes')

const PAID_STATUS = 'succeeded'
const ACCEPTED_STATUSES = new Set([PAID_STATUS, 'processing'])

// Every line must be a real, positive whole quantity - a negative or
// fractional quantity would otherwise lower the computed subtotal.
const assertValidItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) throw new AppError('Cart is empty.', 400)
    for (const item of items) {
        const id = Number(item.variantId ?? item.id)
        const quantity = Number(item.quantity)
        if (!Number.isInteger(id) || id < 1) throw new AppError('Invalid item in cart.', 400)
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) {
            throw new AppError('Invalid item quantity.', 400)
        }
    }
}

// Decides whether a PaymentIntent fetched from Stripe may back an order for
// `items`. `subtotal` is the server-resolved items subtotal, used only for
// intents created before metadata existed (in flight during the deploy).
// Returns the amounts to store; throws AppError(400) otherwise.
const verifyPaymentForOrder = ({ paymentIntent, items, subtotal, fallbackShippingPrice }) => {
    if (!paymentIntent || !ACCEPTED_STATUSES.has(paymentIntent.status)) {
        throw new AppError('Payment has not been completed.', 400)
    }
    // Amounts are compared as US cents everywhere; 5000 in another currency is not $50.
    if (paymentIntent.currency !== 'usd') throw new AppError('Payment currency is not supported.', 400)

    const metadata = paymentIntent.metadata || {}
    let shippingPrice
    if (metadata.itemsHash) {
        if (metadata.itemsHash !== hashItems(items)) {
            throw new AppError('Order items do not match the payment.', 400)
        }
        shippingPrice = Number(metadata.shippingPrice) || 0
    } else {
        if (paymentIntent.amount < toCents(subtotal)) {
            throw new AppError('Payment amount does not cover the order.', 400)
        }
        shippingPrice = Math.max(0, Number(fallbackShippingPrice) || 0)
    }

    return {
        amount: paymentIntent.amount / 100,
        shippingPrice,
        isPaid: paymentIntent.status === PAID_STATUS,
    }
}

module.exports = { assertValidItems, verifyPaymentForOrder }
