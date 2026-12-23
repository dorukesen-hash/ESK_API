const Sequelize = require('sequelize')
const db = require('../index.js')

// The checkout details (addresses, items, carrier) the shopper had entered
// when their payment intent was created. Written by the old checkout; the
// current one (POST /checkout/sessions) keeps the order row itself, and the
// sweep deletes leftover drafts after DRAFT_TTL_MS.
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
