const test = require('node:test')
const assert = require('node:assert/strict')

test('a cart cookie that is not JSON gets an empty cart, not a crashed process', async () => {
    const app = require('../app')
    const server = app.listen(0)
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cart`, {
            headers: { Cookie: 'userCart=%7Bnot-json' },
        })
        assert.equal(res.status, 200)
        assert.deepEqual(await res.json(), [])
    } finally {
        server.close()
    }
})
