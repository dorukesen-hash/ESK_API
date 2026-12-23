const test = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')
const { User } = require('../db/models')
const requireAuth = require('./requireAuth')
const requireAdminForWrites = require('./requireAdminForWrites')

function fakeRes() {
  return {
    statusCode: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

// A token signed at `iatSeconds`, as login would have issued it then.
const tokenAt = (iatSeconds) => jwt.sign({ id: 7, email: 'a@example.com', iat: iatSeconds }, process.env.JWT_SECRET, { expiresIn: '1h' })
const now = Math.floor(Date.now() / 1000)

const run = async (middleware, method, token, user) => {
  User.findByPk = async () => user
  const res = fakeRes()
  let nextCalled = false
  await middleware({ method, cookies: { accessToken: token } }, res, () => { nextCalled = true })
  return { res, nextCalled }
}

test('an access token issued before logout/reset is rejected with 401', async () => {
  const user = { id: 7, isActive: true, tokensValidAfter: new Date((now - 10) * 1000) }
  const { res, nextCalled } = await run(requireAuth, 'GET', tokenAt(now - 60), user)
  assert.equal(nextCalled, false)
  assert.equal(res.statusCode, 401)
})

test('a token issued in the same second as the cut-off still works (login right after a reset)', async () => {
  const user = { id: 7, isActive: true, tokensValidAfter: new Date(now * 1000 + 900) }
  const { nextCalled } = await run(requireAuth, 'GET', tokenAt(now), user)
  assert.equal(nextCalled, true)
})

test('a user who never logged out is not affected', async () => {
  const user = { id: 7, isActive: true, tokensValidAfter: null }
  const { nextCalled } = await run(requireAuth, 'GET', tokenAt(now - 60), user)
  assert.equal(nextCalled, true)
})

test('admin endpoints reject a revoked admin token with 401', async () => {
  const admin = { id: 7, isActive: true, isAdmin: 'admin', tokensValidAfter: new Date((now - 10) * 1000) }
  const { res, nextCalled } = await run(requireAdminForWrites, 'POST', tokenAt(now - 60), admin)
  assert.equal(nextCalled, false)
  assert.equal(res.statusCode, 401)
})
