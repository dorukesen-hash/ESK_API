const test = require('node:test')
const assert = require('node:assert/strict')

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

function loadHandler(nodeEnv) {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = nodeEnv
  delete require.cache[require.resolve('./error')]
  const handler = require('./error')
  process.env.NODE_ENV = previous
  delete require.cache[require.resolve('./error')]
  return handler
}

test('production: unexpected errors return a generic 500 with no stack or internals', () => {
  const res = fakeRes()
  loadHandler('production')(new Error('relation "secret_table" does not exist'), {}, res, () => {})
  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.body, { success: false, message: 'Something went wrong.', data: null })
})

test('production: operational errors keep their status and message, still no stack', () => {
  const error = Object.assign(new Error('Invalid discount code.'), { statusCode: 400, isOperational: true })
  const res = fakeRes()
  loadHandler('production')(error, {}, res, () => {})
  assert.equal(res.statusCode, 400)
  assert.deepEqual(res.body, { success: false, message: 'Invalid discount code.', data: null })
})

test('unset NODE_ENV behaves like production instead of never responding', () => {
  const res = fakeRes()
  loadHandler('')(new Error('boom'), {}, res, () => {})
  assert.equal(res.statusCode, 500)
  assert.equal(res.body.message, 'Something went wrong.')
})

test('development still returns the stack for debugging', () => {
  const res = fakeRes()
  loadHandler('development')(new Error('boom'), {}, res, () => {})
  assert.ok(res.body.dev.stack)
})
