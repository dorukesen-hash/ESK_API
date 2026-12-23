const crypto = require('crypto')
const { Op, literal, col } = require('sequelize')
const Stripe = require('stripe')
const stripe = Stripe(process.env.STRIPE_SECRET_KEY)
const models = require('../db/models')
const { Order, OrderItem, Variant, VariantImages, Image, Carrier, DiscountCode, DiscountCodeRedemption, CheckoutDraft, User } = models
const AppError = require('../utils/appError')
const { resolveOrderPricing, assertPurchasable } = require('../utils/pricing')
const { toCents, validPriceCents, isQuotedPrice, quotedCarrierName } = require('../utils/shippingQuotes')
const { qualifiesForFreeShipping } = require('../utils/shippingRules')
const { reserveStock, releaseStock } = require('../utils/stock')
const {
    PENDING_PAYMENT, confirmOrderPayment, resolvePalletTotalsFromOrderItems, generateCustomUniqueId,
} = require('./orderController')

// How the checkout works:
//   1. POST /checkout/sessions writes the order straight away, marked
//      PENDING_PAYMENT, with prices frozen, stock reserved and the discount
//      code's use counted - and creates the Stripe PaymentIntent for it.
//   2. The shopper pays. Stripe's webhook (confirmOrderPayment) turns the
//      pending row into a real order. Nothing depends on the browser staying
//      open after the card is charged.
//   3. A changed cart/address/shipping option replaces the pending row; one
//      that is never paid is removed after PENDING_TTL_MS (sweep below).
const PENDING_TTL_MS = 2 * 60 * 60 * 1000
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000
const STRIPE_MIN_CHARGE_CENTS = 50

const text = (value) => String(value ?? '').trim()
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

// Returns the cleaned billing/recipient or throws a 400 naming what is missing.
const cleanContact = (billing, recipient) => {
    const b = {
        firstname: text(billing?.firstname), lastname: text(billing?.lastname), email: text(billing?.email).toLowerCase(),
        phone: text(billing?.phone), firstline: text(billing?.firstline), secondline: text(billing?.secondline),
        city: text(billing?.city), state: text(billing?.state).toUpperCase(), zip: text(billing?.zip),
    }
    const r = {
        name: text(recipient?.name), firstline: text(recipient?.firstline), secondline: text(recipient?.secondline),
        email: text(recipient?.email).toLowerCase() || b.email, phone: text(recipient?.phone) || b.phone,
        city: text(recipient?.city), state: text(recipient?.state).toUpperCase(), zip: text(recipient?.zip),
    }
    if (!b.firstname || !b.lastname) throw new AppError('First and last name are required.', 400)
    if (!isEmail(b.email)) throw new AppError('A valid email address is required.', 400)
    if (!r.name || !r.firstline || !r.city) throw new AppError('The shipping address is incomplete.', 400)
    if (!/^[A-Z]{2}$/.test(r.state)) throw new AppError('State must be a 2-letter code.', 400)
    if (!/^\d{5}(-\d{4})?$/.test(r.zip)) throw new AppError('A valid 5-digit ZIP code is required.', 400)
    return { billing: b, recipient: r }
}

const sameSecret = (a, b) => {
    const left = Buffer.from(String(a || ''))
    const right = Buffer.from(String(b || ''))
    return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right)
}

// The PaymentIntent's client secret is what proves a caller owns a checkout
// (guests have no login). Returns { intent, order } or null.
const findSession = async (session) => {
    if (!session?.paymentIntentId || !session?.clientSecret) return null
    let intent
    try {
        intent = await stripe.paymentIntents.retrieve(String(session.paymentIntentId))
    } catch {
        return null
    }
    if (!sameSecret(intent.client_secret, session.clientSecret)) return null
    const order = await Order.unscoped().findOne({ where: { stripePaymentIntentId: intent.id } })
    return order ? { intent, order } : null
}

const itemLines = (orderItems) => orderItems.map((item) => ({ variantId: item.variant_id, quantity: item.quantity }))

// Stripe answered that the PaymentIntent does not exist (not a network/outage error).
const isIntentGone = (err) => err?.code === 'resource_missing' || err?.statusCode === 404

// Removes a checkout that will not be paid: returns its stock and its
// discount-code use, cancels the PaymentIntent and deletes the rows. Returns
// false (and leaves everything in place) if the payment went through after all.
const discardPendingOrder = async (order) => {
    // Stripe took money for it (a different amount): staff decide, never the sweep.
    if (order.extra_informations?.paymentMismatch) return false
    try {
        await stripe.paymentIntents.cancel(order.stripePaymentIntentId)
    } catch (err) {
        // A PaymentIntent Stripe does not know can never be charged: discard as if cancelled.
        if (!isIntentGone(err)) {
            let intent = null
            try {
                intent = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId)
            } catch (retrieveErr) {
                if (!isIntentGone(retrieveErr)) throw err
            }
            if (intent && ['succeeded', 'processing', 'requires_capture'].includes(intent.status)) {
                if (intent.status === 'succeeded') await confirmOrderPayment(intent)
                return false
            }
            // Still chargeable as far as we can tell: keep the order and its stock, the sweep tries again.
            if (intent && intent.status !== 'canceled') throw err
        }
        // Already cancelled or gone: nothing left to charge.
    }

    await Order.sequelize.transaction(async (transaction) => {
        const fresh = await Order.unscoped().findOne({ where: { id: order.id, closure: PENDING_PAYMENT }, transaction, lock: transaction.LOCK.UPDATE })
        if (!fresh) return
        const items = await OrderItem.findAll({ where: { orderId: fresh.id }, transaction })
        await releaseStock(itemLines(items), transaction)
        if (fresh.discountCodeId) {
            await DiscountCode.update(
                { timesUsed: literal('GREATEST(times_used - 1, 0)') },
                { where: { id: fresh.discountCodeId }, transaction }
            )
            await DiscountCodeRedemption.destroy({ where: { orderId: fresh.id }, transaction })
        }
        // Never an order: remove for good rather than soft-delete.
        await OrderItem.destroy({ where: { orderId: fresh.id }, force: true, transaction })
        await fresh.destroy({ force: true, transaction })
    })
    return true
}

// Counts one more use of a code, refusing when the limit was reached in the
// meantime - the check and the increment are a single statement.
const redeemDiscountCode = async (code, transaction) => {
    const [counted] = await DiscountCode.update(
        { timesUsed: literal('times_used + 1') },
        {
            where: { id: code.id, [Op.or]: [{ maxUses: null }, { timesUsed: { [Op.lt]: col('max_uses') } }] },
            transaction,
        }
    )
    if (counted === 0) throw new AppError('This discount code has reached its usage limit.', 400)
}

const totalsOf = (order) => {
    const total = Number(order.price) || 0
    const shipping = Number(order.shippingCharges) || 0
    const discountAmount = Number(order.discountAmount) || 0
    return { subtotal: Math.round((total - shipping) * 100) / 100, discountAmount, shipping, total }
}

// POST /checkout/sessions
// Body: { items: [{ variantId, quantity }], discountCode?, billing, recipient,
//         shipping: { price, carrier }, session?: { paymentIntentId, clientSecret } }
// `session` is the previous answer's, sent when the shopper changes something.
const createCheckoutSession = async (data, reqUser) => {
    const { items, discountCode, shipping, session } = data || {}
    const { billing, recipient } = cleanContact(data?.billing, data?.recipient)

    // Only a logged-in shopper gets account pricing - see resolveOrderOwner.
    const user = reqUser?.id ? await User.findByPk(reqUser.id) : null

    // Whatever this shopper had pending is replaced, never added to.
    const previous = await findSession(session)
    if (previous) {
        if (previous.order.closure !== PENDING_PAYMENT || !(await discardPendingOrder(previous.order))) {
            throw new AppError('This order has already been paid.', 409)
        }
    }

    const pricing = await resolveOrderPricing({ items, user, discountCode, models })
    assertPurchasable(pricing.lines)

    // The carrier is part of the quote: its name must be the one quoted at
    // this price. A free-shipping order needs no quote at all - its carrier
    // is the quoted one when the name matches, else the fixed standard name.
    let shippingCents = 0
    let carrierName = text(shipping?.carrier)
    if (!qualifiesForFreeShipping(pricing.subtotal)) {
        shippingCents = validPriceCents(shipping?.price)
        if (shippingCents === null || !(await isQuotedPrice(items, recipient.zip, shipping.price, carrierName))) {
            throw new AppError('Shipping quote expired or invalid. Please select a shipping option again.', 400)
        }
    } else {
        carrierName = await quotedCarrierName(items, recipient.zip, carrierName, 0)
    }
    const amountCents = toCents(pricing.subtotal) + shippingCents
    if (amountCents < STRIPE_MIN_CHARGE_CENTS) throw new AppError('The order total is too low to pay by card.', 400)

    // Everything that needs its own queries, before the transaction opens.
    const variants = await Variant.findAll({
        where: { id: pricing.lines.map((line) => line.variantId) },
        include: [{ model: VariantImages, include: [{ model: Image }] }],
    })
    const variantById = new Map(variants.map((variant) => [variant.id, variant]))
    const [carrier] = await Carrier.findOrCreate({ where: { name: carrierName } })
    const { totalWeight, totalDeci } = await resolvePalletTotalsFromOrderItems(
        pricing.lines.map((line) => ({ id: line.variantId, quantity: line.quantity }))
    )

    const intent = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: 'usd',
        metadata: { flow: 'checkout_session', userId: user ? String(user.id) : '' },
    })

    let order
    try {
        order = await Order.sequelize.transaction(async (transaction) => {
            await reserveStock(pricing.lines, transaction)
            if (pricing.appliedDiscountCode) await redeemDiscountCode(pricing.appliedDiscountCode, transaction)

            const created = await Order.create({
                name: recipient.name, address: recipient.firstline, firstline: recipient.firstline, secondline: recipient.secondline,
                email: recipient.email, phone: recipient.phone, city: recipient.city, state: recipient.state, zip: recipient.zip,
                shippingCharges: shippingCents / 100,
                price: amountCents / 100,
                isPaid: false,
                stripePaymentIntentId: intent.id,
                discountCodeId: pricing.appliedDiscountCode ? pricing.appliedDiscountCode.id : null,
                discountAmount: pricing.appliedDiscountCode ? pricing.discountAmount : null,
                closure: PENDING_PAYMENT,
                userId: user ? user.id : null,
                orderstatusId: 1,
                uniqueId: generateCustomUniqueId(),
                // Needed to finish the order at payment time; cleared then.
                extra_informations: { checkout: { billing, carrierId: carrier.id, carrierName: carrier.name, totalDeci, totalWeight } },
            }, { transaction })

            await OrderItem.bulkCreate(pricing.lines.map((line) => {
                const variant = variantById.get(line.variantId)
                return {
                    title: variant.title,
                    code: variant.sku,
                    price: line.lineTotal,
                    quantity: line.quantity,
                    imgurl: variant.variant_images?.[0]?.url ?? null,
                    variant_id: variant.id,
                    orderId: created.id,
                }
            }), { transaction })

            if (pricing.appliedDiscountCode) {
                await DiscountCodeRedemption.create({
                    discountCodeId: pricing.appliedDiscountCode.id,
                    userId: user ? user.id : null,
                    orderId: created.id,
                }, { transaction })
            }
            return created
        })
    } catch (err) {
        await stripe.paymentIntents.cancel(intent.id).catch(() => {})
        throw err
    }

    return {
        paymentIntentId: intent.id,
        clientSecret: intent.client_secret,
        ...totalsOf(order),
    }
}

// POST /checkout/sessions/status  { paymentIntentId, clientSecret }
// What the confirmation page shows. Also settles a payment whose webhook has
// not arrived yet, so the page never waits on Stripe's delivery timing.
const getCheckoutSessionStatus = async (session) => {
    const found = await findSession(session)
    if (!found) throw new AppError('Order not found.', 404)
    let { order } = found

    if (order.closure === PENDING_PAYMENT && found.intent.status === 'succeeded') {
        await confirmOrderPayment(found.intent)
        order = await Order.unscoped().findByPk(order.id)
    }

    const items = await OrderItem.findAll({ where: { orderId: order.id } })
    return {
        status: order.isPaid ? 'paid' : found.intent.status === 'processing' ? 'processing' : 'pending',
        orderNumber: order.orderNumber,
        email: order.email,
        lines: items.map((item) => ({
            title: item.title, sku: item.code, quantity: item.quantity, lineTotal: Number(item.price), image: item.imgurl,
        })),
        ...totalsOf(order),
    }
}

// Runs at start-up and every few minutes (see index.js). For checkouts older
// than a couple of minutes: settles the ones Stripe says were paid (a missed
// or failed webhook), and removes the ones nobody paid within PENDING_TTL_MS.
const sweepPendingOrders = async () => {
    const pending = await Order.unscoped().findAll({
        where: { closure: PENDING_PAYMENT, createdAt: { [Op.lt]: new Date(Date.now() - 2 * 60 * 1000) } },
        order: [['createdAt', 'ASC']],
        limit: 50,
    })
    for (const order of pending) {
        try {
            const intent = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId)
            if (intent.status === 'succeeded') {
                await confirmOrderPayment(intent)
            } else if (order.createdAt.getTime() < Date.now() - PENDING_TTL_MS && intent.status !== 'processing') {
                await discardPendingOrder(order)
            }
        } catch (err) {
            console.error(`Pending checkout ${order.id} could not be swept:`, err.message)
        }
    }
    // Leftovers of the previous checkout flow hold customer details too.
    await CheckoutDraft.destroy({ where: { createdAt: { [Op.lt]: new Date(Date.now() - DRAFT_TTL_MS) } } })
}

module.exports = { createCheckoutSession, getCheckoutSessionStatus, sweepPendingOrders, cleanContact, totalsOf, isIntentGone }
