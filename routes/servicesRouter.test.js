const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const axios = require('axios')

// Stubbed before the router is loaded: it destructures these at require time.
// Each test swaps the behaviour through `stub`.
const stub = {
    shipFrom: async () => ({ addressLine: 'x', city: 'x', state: 'TX', zip: '75001' }),
    record: async () => {},
}
require('../controller/shipFromController').getActiveShipFrom = (...a) => stub.shipFrom(...a)
require('../utils/shippingQuotes').recordQuotes = (...a) => stub.record(...a)
require('../db/models').Variant.findAll = async () => [{ id: 1, title: 'Box', pack_length: 10, pack_width: 10, pack_height: 10, pack_weight: 5 }]

const fetchDeadline = AbortSignal.timeout.bind(AbortSignal) // kept: withCarriers replaces AbortSignal.timeout
const app = express().use(express.json()).use('/api/services', require('./servicesRouter'))

const post = async (path, body) => {
    const server = app.listen(0)
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/services/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: fetchDeadline(5000), // a hanging handler fails the test instead of stalling it
        })
        return { status: res.status, text: await res.text() }
    } finally {
        server.close()
    }
}
const cart = (zip) => ({ recipient: { PostalCode: zip }, items: [{ variantId: 1, quantity: 1 }] })
const unavailable = { error: 'Shipping service temporarily unavailable' }

// UPS answers at once; the freight call hangs until its deadline aborts it.
const withCarriers = async (run) => {
    const [realPost, realPut, realTimeout] = [axios.post, axios.put, AbortSignal.timeout]
    const deadlines = []
    AbortSignal.timeout = (ms) => { deadlines.push(ms); return AbortSignal.abort() } // the deadline has already passed
    axios.post = async (url) => url.includes('/oauth/token')
        ? { data: { access_token: 't' } }
        : { data: { RateResponse: { RatedShipment: { TotalCharges: { MonetaryValue: '12.50' } } } } }
    axios.put = (url, body, config) => new Promise((resolve, reject) => {
        if (config?.signal?.aborted) reject(new Error('canceled'))
        config?.signal?.addEventListener('abort', () => reject(new Error('canceled')))
    })
    try {
        await run(deadlines)
    } finally {
        Object.assign(axios, { post: realPost, put: realPut })
        AbortSignal.timeout = realTimeout
    }
}

test('a carrier failure answers with a fixed message, never the carrier\'s own error body', async () => {
    const realPut = axios.put
    axios.put = async () => { throw Object.assign(new Error('Request failed'), { response: { data: { authenticationKey: 'LEAKED-CARRIER-DETAIL' } } }) }
    try {
        const res = await post('sending-options', { recipient: { PostalCode: '75001', StateProvinceCode: 'TX' }, items: [{ variantId: 1, quantity: 1 }] })
        assert.equal(res.status, 500)
        assert.deepEqual(JSON.parse(res.text), unavailable)
        assert.equal(res.text.includes('LEAKED-CARRIER-DETAIL'), false)
    } finally {
        axios.put = realPut
    }
})

test('a failing ship-from lookup answers 500 on both endpoints instead of hanging', async () => {
    stub.shipFrom = async () => { throw new Error('db down') }
    try {
        for (const path of ['sending-options', 'combined-shipping-options']) {
            const res = await post(path, { recipient: { PostalCode: '75002', StateProvinceCode: 'TX' }, items: [{ variantId: 1, quantity: 1 }] })
            assert.equal(res.status, 500, path)
            assert.deepEqual(JSON.parse(res.text), unavailable, path)
        }
    } finally {
        stub.shipFrom = async () => ({ addressLine: 'x', city: 'x', state: 'TX', zip: '75001' })
    }
})

test('a freight request that runs past its 15 s deadline still returns the UPS options', async () => {
    await withCarriers(async (deadlines) => {
        const res = await post('combined-shipping-options', cart('75003'))
        assert.equal(res.status, 200)
        const { options } = JSON.parse(res.text)
        assert.ok(options.length > 0)
        assert.ok(options.every((o) => o.shippingOption === 'UPS'))
        assert.deepEqual(deadlines, [15000])
    })
})

test('the freight-only sending-options call has the same 15 s deadline', async () => {
    await withCarriers(async (deadlines) => {
        const res = await post('sending-options', { recipient: { PostalCode: '75004', StateProvinceCode: 'TX' }, items: [{ variantId: 1, quantity: 1 }] })
        assert.equal(res.status, 500)
        assert.deepEqual(JSON.parse(res.text), unavailable)
        assert.deepEqual(deadlines, [15000])
    })
})

test('a failure re-recording a cached answer answers 500 instead of hanging', async () => {
    await withCarriers(async () => {
        assert.equal((await post('combined-shipping-options', cart('75005'))).status, 200) // fills the cache
        stub.record = async () => { throw new Error('db down') }
        try {
            const res = await post('combined-shipping-options', cart('75005'))
            assert.equal(res.status, 500)
            assert.deepEqual(JSON.parse(res.text), unavailable)
        } finally {
            stub.record = async () => {}
        }
    })
})
