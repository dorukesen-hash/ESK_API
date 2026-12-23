const { z } = require('zod')

// Request bodies as ESK_FE_V2 and ESK_ADMIN send them today. Each schema only
// refuses what no client sends; the handlers keep their own, finer checks.
const required = (error) => z.string({ error }).trim().min(1, { error })
const optionalText = z.string().nullish()
const wholeNumber = (error) => z.union([z.number().int().min(1), z.string().regex(/^\d+$/)], { error })

// Same rule as the storefront's email fields (yup / the browser).
const email = z.string({ error: 'A valid email address is required.' })
    .trim()
    .regex(z.regexes.html5Email, { error: 'A valid email address is required.' })

const contact = (error) => z.object({
    firstname: optionalText, lastname: optionalText, name: optionalText, email: optionalText, phone: optionalText,
    address: optionalText, firstline: optionalText, secondline: optionalText, city: optionalText, state: optionalText, zip: optionalText,
}, { error })

// POST /checkout/sessions - field contents are checked by cleanContact and the pricing code.
const checkoutSession = z.object({
    items: z.array(z.object({
        variantId: wholeNumber('Invalid item in cart.'),
        quantity: wholeNumber('Invalid item quantity.'),
    }), { error: 'Cart is empty.' }).min(1, { error: 'Cart is empty.' }),
    billing: contact('Billing details are required.'),
    recipient: contact('The shipping address is required.'),
    // UPS sends its prices as strings.
    shipping: z.object({ price: z.union([z.number(), z.string()]).nullish(), carrier: optionalText }).optional(),
    discountCode: optionalText,
    session: z.object({ paymentIntentId: z.string(), clientSecret: z.string() }).optional(),
})

// POST /shippingprofiles - the storefront's address book form.
const addressCreate = z.object({
    title: required('Label is required.'),
    firstline: required('Address is required.'),
    secondline: optionalText,
    phone: optionalText,
    city: required('City is required.'),
    state: z.string({ error: 'Use the 2-letter state code.' }).trim().length(2, { error: 'Use the 2-letter state code.' }),
    zip: required('ZIP code is required.'),
})

// PUT /shippingprofiles/:id - the storefront form above, or ESK_ADMIN's
// inline editor, which sends every field and may leave any of them empty.
const addressUpdate = z.object({
    title: optionalText, firstline: optionalText, secondline: optionalText, phone: optionalText,
    city: optionalText, state: optionalText, zip: optionalText,
})

const password = z.string({ error: 'Password must be at least 8 characters.' }).min(8, { error: 'Password must be at least 8 characters.' })

const register = z.object({
    name: required('First name is required.'),
    surname: required('Last name is required.'),
    email,
    password,
})

// Login answers one message for every wrong email/password (see authRouter);
// this only refuses a body without them.
const login = z.object({
    email: required('Email is required.'),
    password: z.string({ error: 'Password is required.' }),
})

const forgotPassword = z.object({ email: required('Email is required.') })

const resetPassword = z.object({ password })

module.exports = { checkoutSession, addressCreate, addressUpdate, register, login, forgotPassword, resetPassword }
