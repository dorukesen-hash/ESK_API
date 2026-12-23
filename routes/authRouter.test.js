const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const express = require('express')
const cookieParser = require('cookie-parser')
const jwt = require('jsonwebtoken')
const { User } = require('../db/models')

// Nothing here reaches a database: the User model's methods are replaced per test.
const app = express()
    .use(express.json())
    .use(cookieParser())
    .use(require('../middleware/auth'))
    .use('/api/auth', require('./authRouter'))
    .use('/api/user', require('./userRouter'))

let server, base
test.before(() => new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve() })
}))
test.after(() => server.close())

const updates = []
User.update = async (fields, options) => { updates.push({ fields, where: options.where }); return [1] }
const now = Math.floor(Date.now() / 1000)
const access = (iat, id = 7) => jwt.sign({ id, email: 'a@example.com', iat }, process.env.JWT_SECRET, { expiresIn: '1h' })
const refresh = (iat, id = 7) => jwt.sign({ id, iat }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' })

const post = (path, { cookie, body } = {}) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body || {}),
})

test('logout stamps tokensValidAfter and drops the stored tokens (all devices)', async () => {
    updates.length = 0
    const res = await post('/api/auth/logout', { cookie: `accessToken=${access(now)}` })
    assert.equal(res.status, 200)
    const update = updates.find((u) => u.where.id === 7)
    assert.ok(update, 'the user row is updated')
    assert.ok(update.fields.tokensValidAfter instanceof Date)
    assert.equal(update.fields.reftoken, null)
    assert.equal(update.fields.token, null)
})

test('password reset stamps tokensValidAfter', async () => {
    updates.length = 0
    User.findOne = async () => ({ id: 7, emailVerifiedAt: new Date(), emailVerifyTokenExpire: new Date(Date.now() + 60000) })
    const res = await post(`/api/auth/reset-password/${crypto.randomBytes(8).toString('hex')}`, { body: { password: 'long-enough-pw' } })
    assert.equal(res.status, 200)
    const update = updates.find((u) => u.where.id === 7)
    assert.ok(update.fields.tokensValidAfter instanceof Date)
    assert.equal(update.fields.reftoken, null)
})

test('refresh refuses a refresh token issued before tokensValidAfter', async () => {
    const old = refresh(now - 60)
    User.findOne = async () => ({ id: 7, isActive: true, reftoken: old, tokensValidAfter: new Date((now - 10) * 1000) })
    const res = await post('/api/auth/refresh-token', { cookie: `refreshToken=${old}` })
    assert.equal(res.status, 403)
})

test('refresh still works for a token issued after tokensValidAfter', async () => {
    const fresh = refresh(now)
    User.findOne = async () => ({ id: 7, email: 'a@example.com', isActive: true, reftoken: fresh, tokensValidAfter: new Date(now * 1000) })
    const res = await post('/api/auth/refresh-token', { cookie: `refreshToken=${fresh}` })
    assert.equal(res.status, 200)
})

test('user-details answers 401 to an access token issued before logout', async () => {
    User.findByPk = async () => ({ id: 7, tokensValidAfter: new Date((now - 10) * 1000) })
    const res = await fetch(`${base}/api/user/user-details`, { headers: { Cookie: `accessToken=${access(now - 60)}` } })
    assert.equal(res.status, 401)
})

test('logout with an expired access cookie and only the refresh cookie still revokes and clears cookies', async () => {
    updates.length = 0
    const rt = refresh(now)
    const expired = jwt.sign({ id: 7, iat: now - 7200, exp: now - 3600 }, process.env.JWT_SECRET)
    User.findOne = async ({ where }) => (where.reftoken === rt ? { id: 7, reftoken: rt } : null)
    const res = await post('/api/auth/logout', { cookie: `accessToken=${expired}; refreshToken=${rt}` })
    assert.equal(res.status, 200)
    const update = updates.find((u) => u.where.id === 7)
    assert.ok(update, 'the refresh token owner is revoked')
    assert.equal(update.fields.reftoken, null)
    const cleared = res.headers.getSetCookie().join('\n')
    assert.match(cleared, /accessToken=;/)
    assert.match(cleared, /refreshToken=;/)
})

test('an invalid access cookie on any other route is still 401 and authenticates nobody', async () => {
    const res = await fetch(`${base}/api/user/user-details`, { headers: { Cookie: 'accessToken=not-a-jwt' } })
    assert.equal(res.status, 401)
})

test('login for an unknown email or a password-less account still runs one bcrypt compare', async () => {
    const bcrypt = require('bcryptjs')
    const realCompare = bcrypt.compare
    let compares = 0
    bcrypt.compare = async (...args) => { compares++; return realCompare(...args) }
    try {
        for (const found of [null, { id: 8, password: '', isActive: true }]) {
            compares = 0
            User.findOne = async () => found
            const res = await post('/api/auth/login', { body: { email: 'nobody@example.com', password: 'whatever-pw' } })
            assert.equal(res.status, 400)
            assert.deepEqual(await res.json(), { message: 'Invalid email or password' })
            assert.equal(compares, 1)
        }
    } finally {
        bcrypt.compare = realCompare
    }
})
