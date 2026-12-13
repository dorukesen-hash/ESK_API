const Sequelize = require('sequelize')
const db = require('../index.js')

// Warehouses / docks shipments can leave from, managed in the admin panel.
// Shipping rates are quoted from the row marked isDefault.
const ShipFromAddress = db.define('ship_from_address', {
    name: { type: Sequelize.STRING, allowNull: false },
    addressLine: { type: Sequelize.STRING, allowNull: false },
    city: { type: Sequelize.STRING, allowNull: false },
    state: { type: Sequelize.STRING(2), allowNull: false },
    zip: { type: Sequelize.STRING(10), allowNull: false },
    isDefault: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
})

module.exports = ShipFromAddress
