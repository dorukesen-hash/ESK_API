const crypto = require('crypto')
const { Op } = require('sequelize')

const QUOTE_TTL_MS = 2 * 60 * 60 * 1000 // 2 hours

const toCents = (price) => Math.round(Number(price) * 100)

// Cart identity independent of key naming (shipping endpoints use
// `variantId`, POST /orders uses `id`) and of line order.
const hashItems = (items) => {
    const normalized = (items || [])
        .map((item) => `${Number(item.variantId ?? item.id)}:${Number(item.quantity)}`)
        .sort()
        .join('|')
    return crypto.createHash('sha256').update(normalized).digest('hex')
}

const validPriceCents = (price) => {
    const cents = toCents(price)
    return Number.isFinite(cents) && cents >= 0 ? cents : null
}

// Called by the shipping-rate endpoints with the options they are about to
// return. Never throws: failing to record a quote must not break rate lookup.
const recordQuotes = async (items, options) => {
    try {
        const { ShippingQuote } = require('../db/models')
        const itemsHash = hashItems(items)
        const expiresAt = new Date(Date.now() + QUOTE_TTL_MS)
        const rows = (options || [])
            .map((option) => ({ cents: validPriceCents(option.priceTotal), carrierName: option.carrierName || null }))
            .filter((row) => row.cents !== null)
            .map((row) => ({ itemsHash, priceCents: row.cents, carrierName: row.carrierName, expiresAt }))
        if (rows.length > 0) await ShippingQuote.bulkCreate(rows)
        await ShippingQuote.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } })
    } catch (err) {
        console.error('Failed to record shipping quotes:', err.message)
    }
}

// True when `price` is one this API quoted for exactly these items and the
// quote has not expired.
const isQuotedPrice = async (items, price) => {
    const cents = validPriceCents(price)
    if (cents === null) return false
    const { ShippingQuote } = require('../db/models')
    const row = await ShippingQuote.findOne({
        where: { itemsHash: hashItems(items), priceCents: cents, expiresAt: { [Op.gt]: new Date() } },
    })
    return Boolean(row)
}

module.exports = { hashItems, toCents, validPriceCents, recordQuotes, isQuotedPrice, QUOTE_TTL_MS }
