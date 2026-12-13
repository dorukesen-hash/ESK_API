const Stripe = require("stripe");
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const models = require("../db/models");
const { resolveOrderPricing, assertPurchasable } = require("../utils/pricing");
const AppError = require("../utils/appError");
const { hashItems, toCents, validPriceCents, isQuotedPrice, isQuotedPriceAnyZip } = require("../utils/shippingQuotes");
const { qualifiesForFreeShipping } = require("../utils/shippingRules");

// The charge amount is computed here, server-side, from real catalog prices -
// never trust a raw dollar amount from the client (that was the previous
// behavior: the browser could set `amount` to anything). `discountCode` (an
// explicitly-typed code) is optional - resolveOrderPricing also auto-tries a
// firstOrderOnly code for logged-in users, same as createOrder, so the two
// stay in agreement on the final amount.
exports.createPaymentIntent = async (data, reqUser) => {
    const { items, shipping, discountCode, billing, recipient } = data;

    if (!Array.isArray(items) || items.length === 0) {
        throw new AppError("Cart is empty.", 400);
    }

    // req.user is only the decoded JWT payload (id/email - see
    // tokenController's getSender()), not a full row: discountPercent isn't
    // in it, so a logged-in customer's blanket discount would silently be
    // dropped from this endpoint's math while still applying in createOrder
    // (which re-fetches the full user). Re-fetch here so both agree.
    const user = reqUser?.id ? await models.User.findByPk(reqUser.id) : null;

    const { subtotal, lines } = await resolveOrderPricing({ items, user, discountCode, models });
    assertPurchasable(lines);

    // The shipping charge used to be whatever number the browser sent (0, or
    // a negative value that discounted the items). It now has to be a price
    // one of the shipping-rate endpoints quoted for exactly this cart - or
    // nothing at all once the cart reaches the free-shipping threshold.
    let shippingCents = 0;
    if (!qualifiesForFreeShipping(subtotal)) {
        shippingCents = validPriceCents(shipping?.price);
        const quoted = recipient?.zip
            ? await isQuotedPrice(items, recipient.zip, shipping.price)
            : await isQuotedPriceAnyZip(items, shipping.price);
        if (shippingCents === null || !quoted) {
            throw new AppError("Shipping quote expired or invalid. Please select a shipping option again.", 400);
        }
    }

    const amount = toCents(subtotal) + shippingCents; // cents

    // metadata ties the intent to the cart it was priced for - createOrder
    // refuses to attach it to an order for any other set of items.
    const paymentIntent = await stripe.paymentIntents.create({
        amount,
        currency: "usd",
        metadata: {
            itemsHash: hashItems(items),
            shippingPrice: (shippingCents / 100).toFixed(2),
            subtotal: subtotal.toFixed(2),
            userId: user ? String(user.id) : "",
        },
    });

    // Keep what the shopper entered so the webhook can still build the order
    // if the browser never gets to POST /orders after paying.
    if (billing && recipient) {
        try {
            await models.CheckoutDraft.create({
                paymentIntentId: paymentIntent.id,
                userId: user ? user.id : null,
                payload: { billing, recipient, items, discountCode: discountCode || null, shipping: { carrier: shipping?.carrier || "", price: shippingCents / 100 } },
            });
        } catch (err) {
            console.error("Failed to save checkout draft:", err.message);
        }
    }

    return {
        clientSecret: paymentIntent.client_secret,
        // What is about to be charged, for the storefront to display.
        subtotal: toCents(subtotal) / 100,
        shipping: shippingCents / 100,
        total: amount / 100,
    };
};

exports.calculateTax = async (data) => {
    const { recipient, line_items } = data;
    try {
        const taxCalculation = await stripe.tax.calculations.create({
            currency: "usd",
            customer_details: {
                address: {
                    postal_code: "10001",
                    country: "US",
                },
                address_source: "shipping",
            },
            line_items: [
                {
                    amount: 5000,
                    reference: "custom_service",
                    tax_behavior: "exclusive",
                    tax_code: "txcd_10000000",
                },
            ],
        });
        return taxCalculation;
    } catch (error) {
        console.error("❌ Error calculating tax:", error);
        throw error;
    }
};

// Registered directly on `app` (not through the JSON-parsed apiRouter) with
// express.raw() so req.body here is the raw byte buffer stripe.webhooks.
// constructEvent needs for signature verification - see app.js.
exports.handleStripeWebhook = async (req, res) => {
    const signature = req.headers["stripe-signature"];
    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, signature, process.env.STRIPE_WEBHOOK_SECRET);
    } catch (err) {
        console.error("Webhook signature verification failed:", err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    try {
        if (event.type === "payment_intent.succeeded") {
            const { confirmOrderPayment, createOrderFromDraft } = require("./orderController");
            const outcome = await confirmOrderPayment(event.data.object);
            if (outcome === "no_order") {
                // Normal case: the browser is about to POST /orders. Give it a
                // moment; if it never does, build the order from the saved draft.
                const delayMs = Number(process.env.CHECKOUT_DRAFT_DELAY_MS) || 15000;
                const paymentIntentId = event.data.object.id;
                setTimeout(() => {
                    createOrderFromDraft(paymentIntentId).catch((err) =>
                        console.error("Failed to create order from checkout draft:", err)
                    );
                }, delayMs).unref();
            }
        }
        res.status(200).json({ received: true });
    } catch (err) {
        console.error("Webhook handler error:", err);
        res.status(500).json({ message: "Webhook handler failed." });
    }
};
