const test = require('node:test')
const assert = require('node:assert/strict')
const requireAdminForWrites = require('./requireAdminForWrites')

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

test('GET requests pass without credentials', async () => {
  let nextCalled = false
  await requireAdminForWrites({ method: 'GET', cookies: {} }, fakeRes(), () => { nextCalled = true })
  assert.equal(nextCalled, true)
})

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  test(`${method} without a cookie is rejected with 401`, async () => {
    const res = fakeRes()
    let nextCalled = false
    await requireAdminForWrites({ method, cookies: {} }, res, () => { nextCalled = true })
    assert.equal(nextCalled, false)
    assert.equal(res.statusCode, 401)
  })
}
