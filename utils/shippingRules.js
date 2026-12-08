// Orders whose items total reaches this amount ship free. Used by the cart
// quote, the payment intent and the invoice so the three can never disagree.
const FREE_SHIPPING_THRESHOLD = 1000

const qualifiesForFreeShipping = (itemsSubtotal) => Number(itemsSubtotal) >= FREE_SHIPPING_THRESHOLD

module.exports = { FREE_SHIPPING_THRESHOLD, qualifiesForFreeShipping }
