const Stripe = require("stripe");
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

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
            const { confirmOrderPayment } = require("./orderController");
            const outcome = await confirmOrderPayment(event.data.object);
            // Every checkout writes its order before the PaymentIntent exists,
            // so a paid intent with no order is not one of ours, or is a bug.
            if (outcome === "no_order") {
                console.error(`Stripe payment ${event.data.object.id} succeeded but matches no order.`);
            }
        }
        res.status(200).json({ received: true });
    } catch (err) {
        console.error("Webhook handler error:", err);
        res.status(500).json({ message: "Webhook handler failed." });
    }
};
