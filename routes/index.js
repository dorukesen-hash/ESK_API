const api = (module.exports = require('express').Router())

const checklogin = require('../middleware/checkLogin')
const requireAuth = require('../middleware/requireAuth')
const requireAdmin = require('../middleware/requireAdmin')
const requireAdminForWrites = require('../middleware/requireAdminForWrites')

// router files
const accountRouter = require('./accountRouter');
const adminRouter = require('./adminRouter');
const authRouter = require('./authRouter');
const carrierRouter = require('./carrierRouter');
const categoryRouter = require('./categoryRouter');
const catalogNodeRouter = require('./catalogNodeRouter');
const discountCodeRouter = require('./discountCodeRouter');
const invoiceRouter = require('./invoiceRouter');
const claimRouter = require('./claimRouter');
const orderRouter = require('./orderRouter');
const orderStatusRouter = require('./orderStatusRouter');
const userRouter = require('./userRouter');
const variantRouter = require('./variantRouter');
const imageRouter = require('./imageRouter');
const cartRouter = require('./cartRouter');
const servicesRouter = require('./servicesRouter');
const stripeRouter = require('./stripeRouter')
const shippingProfile = require('./shippingProfile')
const featuredRouter = require('./featuredRouter')
const searchRouter = require('./searchRouter')
const checkoutRouter = require('./checkoutRouter')

/// Routers
// A
api.use('/account', accountRouter)
api.use('/auth', authRouter)
api.use('/admin', adminRouter)
// B
// C
api.use('/carriers', requireAdminForWrites, carrierRouter)
api.use('/cart', cartRouter)
api.use('/checkout', checkoutRouter)
api.use('/category', requireAdminForWrites, categoryRouter)
api.use('/catalog-node', catalogNodeRouter)
// D
api.use('/discount-codes', discountCodeRouter)
// F
api.use('/featured', requireAdminForWrites, featuredRouter )
// G
// I
api.use('/invoices',invoiceRouter)
api.use('/images', requireAuth, requireAdmin, imageRouter)
api.use('/claims', claimRouter)
// M
// O
api.use('/orders', orderRouter)
api.use('/orderstatuses', requireAdminForWrites, orderStatusRouter)
// P
// Q
// R
// S
api.use('/search', searchRouter)
api.use('/shippingprofiles',shippingProfile)
api.use('/stripe',stripeRouter)

api.use('/services', servicesRouter)
// U
api.use('/user',userRouter)
// v
api.use('/variant',variantRouter)
