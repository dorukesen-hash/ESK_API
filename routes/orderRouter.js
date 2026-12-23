const router = (module.exports = require('express').Router())
const rateLimit = require('express-rate-limit')
const { lookupGuestOrders } = require('../controller/orderController')
const { quoteCart } = require('../controller/quoteController')
const { cartQuoteLimiter } = require('../middleware/rateLimiters')

const guestLookupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many lookup attempts. Please try again later.' },
})

// Cart price quote - public (req.user is set when logged in, so the shopper
// sees their own prices). Body: { items: [{ variantId, quantity }], discountCode? }
// POST /api/orders/quote
router.post('/quote', cartQuoteLimiter, async (req, res, next) => {
    try {
        const data = await quoteCart(req.body, req.user)
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})

// Guest order lookup - no auth. Orders are created by POST /checkout/sessions
// (see checkoutRouter) and managed under /admin; nothing else lives here.
// GET /api/orders/lookup?email=...&orderNumber=...
router.get('/lookup', guestLookupLimiter, async (req, res, next) => {
    try {
        const data = await lookupGuestOrders(req.query)
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})
