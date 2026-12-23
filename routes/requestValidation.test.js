const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const cookieParser = require('cookie-parser')
const jwt = require('jsonwebtoken')

// The real routers with their controllers replaced (nothing reaches a
// database): an invalid body must stop at validate() with 400 and the field
// named; a valid one must reach the handler unchanged.
const stubModule = (path, exports) => {
    const file = require.resolve(path)
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
const calls = []
const record = (name, result) => async (...args) => { calls.push({ name, args }); return result }
stubModule('../controller/checkoutController', { createCheckoutSession: record('createCheckoutSession', { ok: true }), getCheckoutSessionStatus: record('status', {}) })
stubModule('../controller/shippingProfile', {
    getShippingprofiles: record('get', []), saveShippingprofiles: record('save', { id: 1 }),
    editShippingprofiles: record('edit', 1), deleteShippingprofiles: record('delete', 1),
})
stubModule('../utils/isAdminUser', async () => false)
stubModule('../controller/userController', {
    saveUser: record('saveUser', { id: 9 }), getUserByEmail: record('getUserByEmail', null), updateUser: record('updateUser', [1]),
    getUserById: record('getUserById', null), getUserByReftoken: record('getUserByReftoken', null), getUserBy: record('getUserBy', null),
    sendPasswordResetEmail: record('sendPasswordResetEmail'),
})
stubModule('../controller/customerController', { ensureCustomerForUser: record('ensureCustomerForUser', {}) })
stubModule('../utils/emailVerification', { readVerificationToken: () => null, sendVerificationEmail: record('sendVerificationEmail') })

const { User } = require('../db/models')
User.findByPk = async (id) => ({ id, isActive: true, tokensValidAfter: null })

const app = express()
    .use(express.json())
    .use(cookieParser())
    .use(require('../middleware/auth'))
    .use('/api/checkout', require('./checkoutRouter'))
    .use('/api/shippingprofiles', require('./shippingProfile'))
    .use('/api/auth', require('./authRouter'))

let server, base
test.before(() => new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve() })
}))
test.after(() => server.close())

const cookie = `accessToken=${jwt.sign({ id: 7 }, process.env.JWT_SECRET, { expiresIn: '1h' })}`
const send = async (method, path, body) => {
    calls.length = 0
    const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
}
const assertRefused = async (method, path, body, field) => {
    const res = await send(method, path, body)
    assert.equal(res.status, 400)
    assert.equal(typeof res.body.message, 'string')
    assert.ok(res.body.errors.some((error) => error.field === field && typeof error.message === 'string'), JSON.stringify(res.body))
    assert.equal(res.body.message, res.body.errors[0].message)
    assert.equal(calls.length, 0, 'the handler did not run')
}

// What ESK_FE_V2's CheckoutView sends (UPS quotes their price as a string).
const checkoutBody = {
    items: [{ variantId: 12, quantity: 3 }],
    shipping: { price: '42.50', carrier: 'UPS Ground' },
    billing: { firstname: 'Jane', lastname: 'Doe', email: 'jane@example.com', phone: '555', firstline: '1 Main', city: 'Dallas', state: 'TX', zip: '75243' },
    recipient: { name: 'Jane Doe', address: '1 Main', firstline: '1 Main', email: 'jane@example.com', phone: '555', city: 'Dallas', state: 'TX', zip: '75243' },
    discountCode: 'TEN',
    session: { paymentIntentId: 'pi_1', clientSecret: 'pi_1_secret' },
    extra: 'kept',
}

test('POST /checkout/sessions: the storefront body reaches the handler unchanged', async () => {
    const res = await send('POST', '/api/checkout/sessions', checkoutBody)
    assert.equal(res.status, 200)
    assert.deepEqual(calls[0].args[0], checkoutBody)
})

test('POST /checkout/sessions: a bad body is refused with the field named', async () => {
    await assertRefused('POST', '/api/checkout/sessions', { ...checkoutBody, items: [{ variantId: 12, quantity: 1.5 }] }, 'items.0.quantity')
    await assertRefused('POST', '/api/checkout/sessions', { ...checkoutBody, items: [] }, 'items')
    await assertRefused('POST', '/api/checkout/sessions', { ...checkoutBody, billing: 'x' }, 'billing')
})

const address = { title: 'Warehouse', firstline: '1 Main', secondline: '', phone: '', city: 'Dallas', state: 'tx', zip: '75243' }

test('POST /shippingprofiles: the storefront address form reaches the handler unchanged', async () => {
    const res = await send('POST', '/api/shippingprofiles', address)
    assert.equal(res.status, 200)
    assert.deepEqual(calls.find((call) => call.name === 'save').args[0].body, address)
})

test('POST /shippingprofiles: a missing label or a bad state is refused', async () => {
    await assertRefused('POST', '/api/shippingprofiles', { ...address, title: '' }, 'title')
    await assertRefused('POST', '/api/shippingprofiles', { ...address, state: 'Texas' }, 'state')
})

test('PUT /shippingprofiles/:id: the admin editor\'s all-empty fields pass, a non-string is refused', async () => {
    const adminForm = { title: '', firstline: '', secondline: '', city: '', state: '', zip: '', phone: '' }
    const res = await send('PUT', '/api/shippingprofiles/5', adminForm)
    assert.equal(res.status, 200)
    assert.deepEqual(calls.find((call) => call.name === 'edit').args[0].addressInfo, adminForm)
    await assertRefused('PUT', '/api/shippingprofiles/5', { zip: 75243 }, 'zip')
})

test('POST /auth/register: valid passes, a bad email is refused', async () => {
    const body = { name: 'Jane', surname: 'Doe', email: 'jane@example.com', password: 'long-enough' }
    const res = await send('POST', '/api/auth/register', body)
    assert.equal(res.status, 201)
    assert.equal(calls[0].args[0], 'jane@example.com')
    await assertRefused('POST', '/api/auth/register', { ...body, email: 'not-an-email' }, 'email')
    await assertRefused('POST', '/api/auth/register', { ...body, surname: undefined }, 'surname')
})

test('POST /auth/login: valid reaches the handler, a missing email is refused', async () => {
    const res = await send('POST', '/api/auth/login', { email: 'jane@example.com', password: 'whatever' })
    assert.equal(res.status, 400)
    assert.equal(res.body.message, 'Invalid email or password')
    assert.equal(calls[0].name, 'getUserByEmail')
    await assertRefused('POST', '/api/auth/login', { password: 'whatever' }, 'email')
})

test('POST /auth/forgot-password: valid passes, a missing email is refused', async () => {
    const res = await send('POST', '/api/auth/forgot-password', { email: 'jane@example.com' })
    assert.equal(res.status, 200)
    assert.equal(calls[0].name, 'getUserByEmail')
    await assertRefused('POST', '/api/auth/forgot-password', {}, 'email')
})

test('POST /auth/reset-password/:token: valid reaches the handler, a short password is refused', async () => {
    const res = await send('POST', '/api/auth/reset-password/abc', { password: 'long-enough' })
    assert.equal(res.status, 400)
    assert.equal(res.body.message, 'Token invalid or expired')
    assert.equal(calls[0].name, 'getUserBy')
    await assertRefused('POST', '/api/auth/reset-password/abc', { password: 'short' }, 'password')
})
