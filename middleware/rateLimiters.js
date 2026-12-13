const rateLimit = require('express-rate-limit')

const limiter = (windowMs, limit, message) => rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message },
})

// Password guessing / account probing: 10 tries per IP per 15 minutes.
const authLimiter = limiter(15 * 60 * 1000, 10, 'Too many attempts. Please try again later.')
// Card testing: every call creates a PaymentIntent on the live Stripe account.
const paymentLimiter = limiter(15 * 60 * 1000, 20, 'Too many payment attempts. Please try again later.')
// Each call fans out to UPS and the freight broker.
const shippingRateLimiter = limiter(60 * 1000, 20, 'Too many shipping quote requests. Please slow down.')
// The confirmation page asks every 3 seconds; each call reaches Stripe.
const checkoutStatusLimiter = limiter(60 * 1000, 60, 'Too many requests. Please slow down.')
// The cart asks for a price on every change; a few per second is still not normal use.
const cartQuoteLimiter = limiter(60 * 1000, 60, 'Too many requests. Please slow down.')
// Discount-code guessing.
const discountCodeLimiter = limiter(60 * 1000, 20, 'Too many attempts. Please try again later.')
// Each PDF starts a headless browser.
const pdfLimiter = limiter(60 * 1000, 10, 'Too many documents requested. Please try again in a minute.')

module.exports = { authLimiter, paymentLimiter, shippingRateLimiter, checkoutStatusLimiter, cartQuoteLimiter, discountCodeLimiter, pdfLimiter }
