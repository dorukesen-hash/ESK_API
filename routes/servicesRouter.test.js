const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const axios = require('axios')

test('a carrier failure answers with a fixed message, never the carrier\'s own error body', async () => {
    // Stubbed before the router is loaded: it destructures getActiveShipFrom at require time.
    require('../controller/shipFromController').getActiveShipFrom = async () => ({ addressLine: 'x', city: 'x', state: 'TX', zip: '75001' })
    require('../db/models').Variant.findAll = async () => [{ id: 1, title: 'Box', pack_length: 10, pack_width: 10, pack_height: 10, pack_weight: 5 }]
    const realPut = axios.put
    axios.put = async () => { throw Object.assign(new Error('Request failed'), { response: { data: { authenticationKey: 'LEAKED-CARRIER-DETAIL' } } }) }

    const app = express().use(express.json()).use('/api/services', require('./servicesRouter'))
    const server = app.listen(0)
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/services/sending-options`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipient: { PostalCode: '75001', StateProvinceCode: 'TX' }, items: [{ variantId: 1, quantity: 1 }] }),
        })
        const text = await res.text()
        assert.equal(res.status, 500)
        assert.deepEqual(JSON.parse(text), { error: 'Shipping service temporarily unavailable' })
        assert.equal(text.includes('LEAKED-CARRIER-DETAIL'), false)
    } finally {
        axios.put = realPut
        server.close()
    }
})
