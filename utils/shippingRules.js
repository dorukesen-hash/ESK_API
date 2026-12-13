// Orders whose items total - after every discount, i.e. what the customer
// actually pays for the goods - reaches this amount ship free. Used by the
// cart quote and the payment so they can never disagree.
const FREE_SHIPPING_THRESHOLD = 1000

const qualifiesForFreeShipping = (subtotal) => Number(subtotal) >= FREE_SHIPPING_THRESHOLD

module.exports = { FREE_SHIPPING_THRESHOLD, qualifiesForFreeShipping }
