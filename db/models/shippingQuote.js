const Sequelize = require('sequelize')
const db = require('../index.js')

// One row per shipping option the API actually quoted for a given cart. The
// payment-intent endpoint only accepts a shipping price that matches a live
// row here, so the browser can no longer choose its own shipping charge.
const ShippingQuote = db.define(
    'shipping_quote',
    {
        itemsHash: { type: Sequelize.STRING(64), allowNull: false },
        priceCents: { type: Sequelize.INTEGER, allowNull: false },
        carrierName: { type: Sequelize.STRING, allowNull: true },
        expiresAt: { type: Sequelize.DATE, allowNull: false },
    },
    { updatedAt: false, indexes: [{ fields: ['items_hash'] }] }
)

module.exports = ShippingQuote
