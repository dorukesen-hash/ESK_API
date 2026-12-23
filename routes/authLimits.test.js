const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const cookieParser = require('cookie-parser')

// Own file, so its process starts with fresh limiter counts. No request here reaches a database.
const app = express().use(express.json()).use(cookieParser()).use('/api/auth', require('./authRouter'))

let server, base
test.before(() => new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve() })
}))
test.after(() => server.close())

const post = (path, body = {}) => fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const statusesOf = async (path, times) => {
    const out = []
    for (let i = 0; i < times; i++) out.push((await post(path)).status)
    return out
}

test('using up the login allowance leaves forgot-password its own', async () => {
    const login = await statusesOf('/api/auth/login', 11)
    assert.equal(login.at(-1), 429, 'login itself is limited')
    assert.equal((await post('/api/auth/forgot-password', { email: 'nobody@example.com' })).status, 200)
})

test('logout and refresh-token are limited, with room for normal use', async () => {
    const logout = await statusesOf('/api/auth/logout', 31)
    assert.equal(logout.filter((s) => s === 429).length, 1)
    const refresh = await statusesOf('/api/auth/refresh-token', 61)
    assert.equal(refresh.filter((s) => s === 429).length, 1)
})
