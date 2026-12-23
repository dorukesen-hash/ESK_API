const AppError = require('./appError')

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

module.exports = { assertValidItems }
