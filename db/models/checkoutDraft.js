const Sequelize = require('sequelize')
const db = require('../index.js')

// The checkout details (addresses, items, carrier) the shopper had entered
// when their payment intent was created. If the payment succeeds but the
// browser never gets to POST /orders (tab closed, connection lost), the
// Stripe webhook builds the order from this row instead of losing it.
const CheckoutDraft = db.define(
    'checkout_draft',
    {
        paymentIntentId: { type: Sequelize.STRING, allowNull: false, unique: true },
        userId: { type: Sequelize.INTEGER, allowNull: true },
        payload: { type: Sequelize.JSONB, allowNull: false },
    },
    { updatedAt: false }
)

module.exports = CheckoutDraft
