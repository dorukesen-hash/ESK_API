const router = (module.exports = require('express').Router())
const rateLimit = require('express-rate-limit')
const { createOrder, lookupGuestOrders } = require('../controller/orderController')
const AppError = require('../utils/appError')
const { quoteCart } = require('../controller/quoteController')
const requireAuth = require('../middleware/requireAuth')
const requireAdmin = require('../middleware/requireAdmin')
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

// Guest order lookup - no auth. Registered before the /orders/ admin route
// below only to keep every /orders/* route grouped by how it's reached
// (public, then admin-header-driven, then the plain POST) rather than any
// functional requirement - the paths don't collide.
// GET /api/orders/lookup?email=...&orderNumber=...
router.get('/lookup', guestLookupLimiter, async (req, res, next) => {
    try {
        const data = await lookupGuestOrders(req.query)
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})


// Save order
// POST /api/orders
router.post('/', async (req, res, next) => {
    try {
        const { user, body } = req
        const data = await createOrder({userInfo:user, order:body})
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})
