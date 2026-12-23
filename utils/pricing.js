const { Op, literal, col } = require('sequelize');
const { SpecialPrices, DiscountCode } = require('../db/models');
const AppError = require('./appError');
const { assertValidItems } = require('./paymentVerification');

// Mirrors ESK_FE's hooks/service.js calculatePrice() tier selection, but
// checked high-to-low - the FE version's `quantity > 4` branch runs before
// its `quantity > 9` branch, so 10+ unit orders are silently billed at the
// five_nine_units rate there. Fixed here since this becomes the source of
// truth for stored order prices.
const resolveTierPrice = (variant, quantity) => {
    // A full pallet's worth (units_per_pallet) or more is billed at the
    // pallet price per unit - automatically, no "order by pallet" switch.
    const unitsPerPallet = Number(variant.units_per_pallet);
    if (Number(variant.pallet_pricing) > 0 && unitsPerPallet > 0 && quantity >= unitsPerPallet) {
        return variant.pallet_pricing;
    }
    if (quantity >= 10) return variant.ten_plus_units;
    if (quantity >= 5) return variant.five_nine_units;
    return variant.one_four_units;
};

// Per-customer pricing: the customer pays whichever is cheaper of
//   1. the quantity-tiered price (1-4 / 5-9 / 10+ / full pallet), with the
//      user's blanket discountPercent (if any) applied - unless
//      skipUserDiscount is passed (used to compute the "no blanket discount"
//      comparison subtotal for discount codes; see resolveOrderPricing), and
//   2. a SpecialPrices row for this (user, variant) - a flat price set by an
//      admin for this specific customer.
// Guests / users with neither just get the plain tiered price.
const resolveVariantPrice = async (variant, quantity, user, opts = {}) => {
    const tierPrice = resolveTierPrice(variant, quantity);
    let price = tierPrice == null ? null : parseFloat(tierPrice);

    if (price != null && !opts.skipUserDiscount) {
        const pct = user?.discountPercent != null ? parseFloat(user.discountPercent) : 0;
        if (pct > 0) {
            price = price * (1 - pct / 100);
        }
    }

    if (user) {
        const override = await SpecialPrices.findOne({
            where: { userId: user.id, variantId: variant.id },
        });
        if (override && override.price != null) {
            const special = parseFloat(override.price);
            return price == null ? special : Math.min(price, special);
        }
    }

    return price;
};

// Attached to variant responses (GET /variant/:id, POST /variant/id-list) so
// the storefront can show/submit the correct per-customer price BEFORE
// checkout, instead of only finding out at order-creation time. `null` when
// there's no logged-in user - FE falls back to plain tiered pricing.
const getPricingOverrideInfo = async (variant, user) => {
    if (!user) return null;

    const override = await SpecialPrices.findOne({
        where: { userId: user.id, variantId: variant.id },
    });

    return {
        hasOverride: Boolean(override),
        overridePrice: override && override.price != null ? parseFloat(override.price) : null,
        discountPercent: user.discountPercent != null ? parseFloat(user.discountPercent) : null,
    };
};

const SHOP_TIME_ZONE = 'America/Chicago';

// validUntil holds midnight UTC of the last day chosen; the code must keep
// working until that calendar day is over where the shop is.
const isPastLastDay = (validUntil, now = new Date()) => {
    const lastDay = new Date(validUntil).toISOString().slice(0, 10);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TIME_ZONE }).format(now); // YYYY-MM-DD
    return today > lastDay;
};

// Validates a discount code against the given (pre-discount) items subtotal
// and customer. Throws AppError with a customer-facing message on any
// failure - callers decide whether that's fatal (a code the customer typed
// themselves) or should be swallowed (an auto-applied first-order code the
// customer never asked for).
const validateDiscountCode = async (rawCode, { subtotal, user, models }) => {
    const { DiscountCode, DiscountCodeRedemption, Order } = models;
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) throw new AppError('No discount code provided.', 400);

    const row = await DiscountCode.findOne({ where: { code } });
    if (!row) throw new AppError('Invalid discount code.', 400);
    if (!row.isActive) throw new AppError('This discount code is no longer active.', 400);

    const now = new Date();
    if (row.validFrom && now < new Date(row.validFrom)) {
        throw new AppError('This discount code is not yet valid.', 400);
    }
    if (row.validUntil && isPastLastDay(row.validUntil, now)) {
        throw new AppError('This discount code has expired.', 400);
    }
    if (row.minOrderAmount != null && subtotal < parseFloat(row.minOrderAmount)) {
        throw new AppError(`This code requires a minimum order of $${parseFloat(row.minOrderAmount).toFixed(2)}.`, 400);
    }
    if (row.maxUses != null && row.timesUsed >= row.maxUses) {
        throw new AppError('This discount code has reached its usage limit.', 400);
    }

    if (row.firstOrderOnly || row.maxUsesPerCustomer != null) {
        if (!user) throw new AppError('Please sign in to use this code.', 400);
    }
    if (row.firstOrderOnly) {
        const priorOrders = await Order.count({ where: { userId: user.id } });
        if (priorOrders > 0) throw new AppError('This code is only valid on your first order.', 400);
    }
    if (row.maxUsesPerCustomer != null) {
        const used = await DiscountCodeRedemption.count({ where: { discountCodeId: row.id, userId: user.id } });
        if (used >= row.maxUsesPerCustomer) {
            throw new AppError('You have already used this discount code the maximum number of times.', 400);
        }
    }

    return row;
};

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

const computeDiscountAmount = (discountCodeRow, subtotal) => {
    const amount = discountCodeRow.type === 'fixed'
        ? parseFloat(discountCodeRow.value)
        : subtotal * (parseFloat(discountCodeRow.value) / 100);
    return Math.max(0, Math.min(amount, subtotal));
};

const minOrderQuantity = (variant) => {
    const min = Math.floor(Number(variant.min_order_quantity_unit));
    return Number.isFinite(min) && min > 1 ? min : 1;
};

const statusOf = (variant) => String(variant.status || '').trim().toLowerCase();

// Units that can still be sold, or null when there is no limit: the item's
// stock is not tracked (stock_quantity empty) or it is on back order.
const stockLeft = (variant) => {
    if (variant.stock_quantity == null || statusOf(variant) === 'back order') return null;
    return Math.max(0, Number(variant.stock_quantity) || 0);
};

// "Back Order" items can still be ordered; "Not Available" and sold-out ones cannot.
const isAvailable = (variant) => statusOf(variant) !== 'not available' && stockLeft(variant) !== 0;

// Checked before a payment is started (never after: a paid cart must still
// become an order). `lines` come from resolveOrderPricing.
const assertPurchasable = (lines) => {
    for (const line of lines) {
        const name = line.sku || `Item ${line.variantId}`;
        if (!line.available) throw new AppError(`${name} is not available at the moment. Please remove it from your cart.`, 400);
        if (line.quantity < line.minQuantity) {
            throw new AppError(`${name} has a minimum order quantity of ${line.minQuantity}.`, 400);
        }
        if (line.stock != null && line.quantity > line.stock) {
            throw new AppError(`Only ${line.stock} of ${name} left in stock.`, 400);
        }
    }
};

// Single source of truth for "what does this cart's items subtotal cost,
// after whichever discount actually wins" - shared by POST /checkout/sessions
// (createCheckoutSession: the stored order total and the Stripe charge) and
// the cart quote (POST /orders/quote), so the two can never drift apart.
//
// A discount code and the customer's blanket discountPercent don't stack -
// per user decision, whichever discount is larger wins for the whole order.
// If no code is explicitly given, an active firstOrderOnly code is tried
// automatically for logged-in users (the migrated "first order 10% off"),
// but silently skipped if the customer doesn't actually qualify - only an
// explicitly-typed code's validation failure is surfaced as an error.
//
// A line whose price is blank or zero is refused - it used to be sold for $0.
// Only the cart quote passes unpricedAsUnavailable, to show it as unavailable.
const resolveOrderPricing = async ({ items, user, discountCode, models, unpricedAsUnavailable = false }) => {
    assertValidItems(items);
    const { Variant } = models;

    let subtotalWithUserPct = 0;
    let subtotalNoPct = 0;
    const lines = [];
    for (const item of items) {
        const variant = await Variant.findByPk(item.variantId ?? item.id);
        if (!variant) {
            throw new AppError(`Variant ${item.variantId ?? item.id} not found.`, 400);
        }
        const withPct = await resolveVariantPrice(variant, item.quantity, user);
        const noPct = await resolveVariantPrice(variant, item.quantity, user, { skipUserDiscount: true });
        const priced = withPct > 0 && noPct > 0;
        if (!priced && !unpricedAsUnavailable) {
            throw new AppError(`${variant.sku || `Item ${variant.id}`} has no price and cannot be ordered. Please remove it from your cart.`, 400);
        }
        const unitPrice = priced ? withPct : 0;
        subtotalWithUserPct += unitPrice * item.quantity;
        subtotalNoPct += (priced ? noPct : 0) * item.quantity;
        lines.push({
            variantId: variant.id, quantity: Number(item.quantity), unitPrice, lineTotal: unitPrice * item.quantity,
            sku: variant.sku, minQuantity: minOrderQuantity(variant), available: priced && isAvailable(variant),
            stock: stockLeft(variant),
        });
    }

    const explicitCode = Boolean(discountCode);
    let codeToTry = discountCode || null;
    if (!codeToTry && user) {
        const auto = await models.DiscountCode.findOne({ where: { firstOrderOnly: true, isActive: true } });
        if (auto) codeToTry = auto.code;
    }

    let appliedDiscountCode = null;
    let subtotalWithCode = null;
    if (codeToTry) {
        try {
            const row = await validateDiscountCode(codeToTry, { subtotal: subtotalNoPct, user, models });
            appliedDiscountCode = row;
            subtotalWithCode = subtotalNoPct - computeDiscountAmount(row, subtotalNoPct);
        } catch (err) {
            if (explicitCode) throw err;
            // auto-applied code wasn't eligible - just fall back to normal pricing
        }
    }

    let subtotal = subtotalWithUserPct;
    let winningCode = null;
    if (appliedDiscountCode != null && subtotalWithCode < subtotal) {
        subtotal = subtotalWithCode;
        winningCode = appliedDiscountCode;
    }

    return {
        // Per-line prices before any discount code (what OrderItem rows store)
        // and their sum - the figure the free-shipping threshold is checked against.
        lines,
        itemsSubtotal: subtotalWithUserPct,
        subtotal,
        // The code actually reflected in `subtotal` (null if the blanket
        // discountPercent won instead, or no code applied at all).
        appliedDiscountCode: winningCode,
        discountAmount: winningCode ? subtotalNoPct - subtotalWithCode : 0,
        // The code that passed validation, whether or not it ended up
        // winning against the blanket discount - lets a caller (e.g. the
        // cart page's coupon preview) tell the difference between "invalid
        // code" and "valid code, but your existing discount is already better".
        validatedDiscountCode: appliedDiscountCode,
    };
};

module.exports = {
    resolveVariantPrice,
    resolveTierPrice,
    getPricingOverrideInfo,
    validateDiscountCode,
    isPastLastDay,
    computeDiscountAmount,
    redeemDiscountCode,
    resolveOrderPricing,
    assertPurchasable,
};
