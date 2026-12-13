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

// A quote is only good for the cart AND the destination it was priced for -
// otherwise a rate fetched for a nearby ZIP could pay for a far one.
const quoteKey = (items, zip) => {
    const zip5 = String(zip ?? '').trim().slice(0, 5)
    return crypto.createHash('sha256').update(`${hashItems(items)}|${zip5}`).digest('hex')
}

const validPriceCents = (price) => {
    const cents = toCents(price)
    return Number.isFinite(cents) && cents >= 0 ? cents : null
}

// Called by the shipping-rate endpoints with the options they are about to
// return. Never throws: failing to record a quote must not break rate lookup.
const recordQuotes = async (items, zip, options) => {
    try {
        const { ShippingQuote } = require('../db/models')
        // shortcut: also stored without the ZIP, for the old storefront, which starts
        // its payment without an address; drop the second key with POST /stripe/create-payment-intent.
        const keys = [quoteKey(items, zip), hashItems(items)]
        const expiresAt = new Date(Date.now() + QUOTE_TTL_MS)
        const rows = (options || [])
            .map((option) => ({ cents: validPriceCents(option.priceTotal), carrierName: option.carrierName || null }))
            .filter((row) => row.cents !== null)
            .flatMap((row) => keys.map((itemsHash) => ({ itemsHash, priceCents: row.cents, carrierName: row.carrierName, expiresAt })))
        if (rows.length > 0) await ShippingQuote.bulkCreate(rows)
        await ShippingQuote.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } })
    } catch (err) {
        console.error('Failed to record shipping quotes:', err.message)
    }
}

// True when `price` is one this API quoted for exactly these items going to
// this ZIP code, and the quote has not expired. With `carrierName`, the quote
// must also be that carrier's - a cheap carrier's price cannot buy another's service.
const isQuotedPrice = async (items, zip, price, carrierName) => {
    const cents = validPriceCents(price)
    if (cents === null || !/^\d{5}/.test(String(zip ?? '').trim())) return false
    return hasQuote({ itemsHash: quoteKey(items, zip), priceCents: cents, ...(carrierName === undefined ? {} : { carrierName }) })
}

// Old storefront only: the quote is checked against the cart, not the address.
const isQuotedPriceAnyZip = async (items, price) => {
    const cents = validPriceCents(price)
    return cents === null ? false : hasQuote({ itemsHash: hashItems(items), priceCents: cents })
}

// Stored on orders whose carrier did not come from a recorded quote.
const STANDARD_CARRIER = 'Standard Shipping'

// The carrier name an order may store: the one the client sent when a live
// quote for this cart named it (at `price`, unless shipping is free), else
// STANDARD_CARRIER. Without a `zip` only the cart is checked (old storefront).
const quotedCarrierName = async (items, zip, carrierName, price) => {
    const name = String(carrierName ?? '').trim()
    if (!name) return STANDARD_CARRIER
    const where = { itemsHash: zip == null ? hashItems(items) : quoteKey(items, zip), carrierName: name }
    const cents = validPriceCents(price)
    if (cents) where.priceCents = cents
    return (await hasQuote(where)) ? name : STANDARD_CARRIER
}

const hasQuote = async (where) => {
    const { ShippingQuote } = require('../db/models')
    const row = await ShippingQuote.findOne({
        where: { ...where, expiresAt: { [Op.gt]: new Date() } },
    })
    return Boolean(row)
}

module.exports = { hashItems, quoteKey, toCents, validPriceCents, recordQuotes, isQuotedPrice, isQuotedPriceAnyZip, quotedCarrierName, STANDARD_CARRIER, QUOTE_TTL_MS }
