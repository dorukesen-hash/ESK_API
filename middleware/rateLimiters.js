const rateLimit = require('express-rate-limit')

const limiter = (windowMs, limit, message) => rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message },
})

// Password guessing / account probing: 10 tries per IP per 15 minutes.
// A factory: each auth endpoint gets its own count, so failed logins do not
// use up the password-reset allowance.
const authLimiter = () => limiter(15 * 60 * 1000, 10, 'Too many attempts. Please try again later.')
// The admin and storefront refresh by themselves on a 401 (about once an hour
// per tab), and an office shares one IP: keep these loose.
const logoutLimiter = limiter(15 * 60 * 1000, 30, 'Too many requests. Please try again later.')
const refreshLimiter = limiter(15 * 60 * 1000, 60, 'Too many requests. Please try again later.')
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

module.exports = { authLimiter, logoutLimiter, refreshLimiter,paymentLimiter, shippingRateLimiter, checkoutStatusLimiter, cartQuoteLimiter, discountCodeLimiter, pdfLimiter }
