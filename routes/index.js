const api = (module.exports = require('express').Router())

const checklogin = require('../middleware/checkLogin')
const requireAuth = require('../middleware/requireAuth')
const requireAdmin = require('../middleware/requireAdmin')
const requireAdminForWrites = require('../middleware/requireAdminForWrites')

// router files
const accountRouter = require('./accountRouter');
const adminRouter = require('./adminRouter');
const authRouter = require('./authRouter');
const carrierPriceRouter = require('./carrierPriceRouter');
const carrierRouter = require('./carrierRouter');
const categoryRouter = require('./categoryRouter');
const catalogNodeRouter = require('./catalogNodeRouter');
const cookieRouter = require('./cookieRouter');
const customerRouter = require('./customerRouter');
const deciRouter = require('./deciRouter');
const discountCodeRouter = require('./discountCodeRouter');
const descriptionRouter = require('./descriptionRouter');
const dimensionRouter = require('./dimensionRouter');
const invoiceRouter = require('./invoiceRouter');
const claimRouter = require('./claimRouter');
const orderItemRouter = require('./orderItemRouter');
const orderItemStatusRouter = require('./orderItemStatusRouter');
const orderRouter = require('./orderRouter');
const orderStatusRouter = require('./orderStatusRouter');
const packageInfoRouter = require('./packageInfoRouter');
const palletInfoRouter = require('./palletInfoRouter');
const priceRouter = require('./priceRouter');
const productRouter = require('./productRouter');
const r2Router = require('./r2Router');
const specificationRouter = require('./specificationRouter');
const subCategoryController = require('./subCategoryRouter');
const userRouter = require('./userRouter');
const variantRouter = require('./variantRouter');
const imageRouter = require('./imageRouter');
const cartRouter = require('./cartRouter');
const servicesRouter = require('./servicesRouter');
const stripeRouter = require('./stripeRouter')
const shippingProfile = require('./shippingProfile')
const featuredRouter = require('./featuredRouter')
const searchRouter = require('./searchRouter')

/// Routers
// A
api.use('/account', accountRouter)
api.use('/auth', authRouter)
api.use('/admin', adminRouter)
// B
// C
api.use('/carriers', requireAdminForWrites, carrierRouter)
api.use('/cart', cartRouter)
api.use('/carrierprice', requireAdminForWrites, carrierPriceRouter)
api.use('/category', requireAdminForWrites, categoryRouter)
api.use('/catalog-node', catalogNodeRouter)
api.use('/customer', requireAuth, requireAdmin, customerRouter)
api.use('/cookie', cookieRouter)
// D
api.use('/deci', requireAdminForWrites, deciRouter)
api.use('/discount-codes', discountCodeRouter)
api.use('/description', requireAdminForWrites, descriptionRouter)
api.use('/dimension', requireAdminForWrites, dimensionRouter)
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
api.use('/orderitem', requireAuth, requireAdmin, orderItemRouter)
api.use('/orderstatuses', requireAdminForWrites, orderStatusRouter)
api.use('/orderitemstatuses', requireAdminForWrites, orderItemStatusRouter)
// P
api.use('/package', requireAdminForWrites, packageInfoRouter)
api.use('/pallet', requireAdminForWrites, palletInfoRouter)
api.use('/price', requireAdminForWrites, priceRouter)
api.use('/product', requireAdminForWrites, productRouter)
// Q
// R
api.use('/r2', requireAuth, requireAdmin, r2Router)
// S
api.use('/search', searchRouter)
api.use('/shippingprofiles',shippingProfile)
api.use('/specification', requireAdminForWrites, specificationRouter)
api.use('/subcategory', requireAdminForWrites, subCategoryController)
api.use('/stripe',stripeRouter)

api.use('/services', servicesRouter)
// U
api.use('/user',userRouter)
// v
api.use('/variant',variantRouter)
