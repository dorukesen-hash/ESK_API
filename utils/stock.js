const { Op, literal } = require('sequelize')
const AppError = require('./appError')

const isBackOrder = (variant) => String(variant.status || '').trim().toLowerCase() === 'back order'

// Takes `lines` ([{ variantId, quantity }]) out of stock, atomically per
// item: two checkouts racing for the last units cannot both get them.
// Items whose stock is not tracked (stock_quantity empty) are left alone - and
// releaseStock leaves them alone the same way. A back-order item is never
// refused: it is counted down while it has the units, and counted back up on release.
const reserveStock = async (lines, transaction) => {
    const { Variant } = require('../db/models')
    for (const { variantId, quantity } of lines) {
        const [taken] = await Variant.update(
            { stock_quantity: literal(`stock_quantity - ${Number(quantity)}`) },
            { where: { id: variantId, stock_quantity: { [Op.gte]: quantity } }, transaction }
        )
        if (taken > 0) continue
        const variant = await Variant.findByPk(variantId, { transaction })
        if (!variant) throw new AppError(`Variant ${variantId} not found.`, 400)
        if (variant.stock_quantity == null || isBackOrder(variant)) continue
        throw new AppError(`Only ${Math.max(0, variant.stock_quantity)} of ${variant.sku || variant.title} left in stock.`, 400)
    }
}

// Puts reserved units back (abandoned or expired checkout).
const releaseStock = async (lines, transaction) => {
    const { Variant } = require('../db/models')
    for (const { variantId, quantity } of lines) {
        const variant = await Variant.findByPk(variantId, { transaction })
        if (!variant || variant.stock_quantity == null) continue
        await Variant.update(
            { stock_quantity: literal(`stock_quantity + ${Number(quantity)}`) },
            { where: { id: variantId }, transaction }
        )
    }
}

// For sales that cannot be refused any more (already paid for in the old
// checkout, or entered by an admin): counts the units out, never below zero.
const takeStock = async (lines, transaction) => {
    const { Variant } = require('../db/models')
    for (const { variantId, quantity } of lines) {
        const variant = await Variant.findByPk(variantId, { transaction })
        if (!variant || variant.stock_quantity == null) continue
        await Variant.update(
            { stock_quantity: literal(`GREATEST(stock_quantity - ${Number(quantity)}, 0)`) },
            { where: { id: variantId }, transaction }
        )
    }
}

module.exports = { reserveStock, releaseStock, takeStock }
