const test = require('node:test')
const assert = require('node:assert/strict')
const { requireTrustedOrigin } = require('./security')

const guard = requireTrustedOrigin(['https://www.eskpackaging.com'])

const run = (method, origin) => {
    const res = { statusCode: null, status(code) { this.statusCode = code; return this }, json() { return this } }
    let passed = false
    guard({ method, headers: origin ? { origin } : {} }, res, () => { passed = true })
    return { passed, statusCode: res.statusCode }
}

test('a write from an unknown site is refused', () => {
    assert.deepEqual(run('POST', 'https://evil.example'), { passed: false, statusCode: 403 })
})

test('a write from our own front end passes', () => {
    assert.equal(run('POST', 'https://www.eskpackaging.com').passed, true)
})

test('reads and origin-less requests pass', () => {
    assert.equal(run('GET', 'https://evil.example').passed, true)
    assert.equal(run('DELETE').passed, true)
})
