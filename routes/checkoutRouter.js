const router = (module.exports = require('express').Router())
const { createCheckoutSession, getCheckoutSessionStatus } = require('../controller/checkoutController')
const { paymentLimiter, checkoutStatusLimiter } = require('../middleware/rateLimiters')
const validate = require('../middleware/validate')
const schemas = require('../middleware/requestSchemas')

// POST /api/checkout/sessions - start (or replace) a checkout; see checkoutController.
router.post('/sessions', paymentLimiter, validate(schemas.checkoutSession), async (req, res, next) => {
    try {
        res.status(200).send(await createCheckoutSession(req.body, req.user))
    } catch (error) {
        next(error)
    }
})

// POST /api/checkout/sessions/status - POST so the client secret never lands in access logs.
router.post('/sessions/status', checkoutStatusLimiter, async (req, res, next) => {
    try {
        res.status(200).send(await getCheckoutSessionStatus(req.body))
    } catch (error) {
        next(error)
    }
})
