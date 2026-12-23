const test = require('node:test')
const assert = require('node:assert/strict')

// The old storefront's checkout and server-side cart. The current storefront
// uses /checkout/sessions; these stay gone so their weaker checks cannot be
// reached again.
const REMOVED = [
    ['POST', '/api/orders'],
    ['POST', '/api/stripe/create-payment-intent'],
    ['POST', '/api/stripe/calculate-tax'],
    ['GET', '/api/cart'],
    ['PUT', '/api/cart/update'],
    ['DELETE', '/api/cart/delete'],
]

test('the old checkout and cart endpoints no longer exist', async () => {
    const app = require('../app')
    const server = app.listen(0)
    try {
        for (const [method, path] of REMOVED) {
            const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: method === 'GET' ? undefined : '{}',
            })
            assert.equal(res.status, 404, `${method} ${path}`)
        }
    } finally {
        server.close()
    }
})

test('responses no longer set the old userCart cookie', async () => {
    const app = require('../app')
    const server = app.listen(0)
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/no-such-route`)
        assert.equal((res.headers.get('set-cookie') || '').includes('userCart'), false)
    } finally {
        server.close()
    }
})
