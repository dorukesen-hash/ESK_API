const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const jwt = require('jsonwebtoken')
const { User } = require('../db/models')

User.findByPk = async (id) => ({ id, isActive: true, isAdmin: 'admin' })
const adminCookie = `accessToken=${jwt.sign({ id: 1 }, process.env.JWT_SECRET)}`

// The routers only; nothing reaches R2 or a database before multer answers.
const app = express()
    .use('/api/images', require('./imageRouter'))
    .use(require('cookie-parser')())
    .use('/api/admin', require('./adminRouter'))
    .use(require('../middleware/error'))

let server, base
test.before(() => new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve() })
}))
test.after(() => server.close())

const upload = (path, bytes, type, name) => {
    const form = new FormData()
    form.append('file', new Blob([Buffer.alloc(bytes)], { type }), name)
    return fetch(`${base}${path}`, { method: 'POST', body: form, headers: { Cookie: adminCookie } })
}

test('an image over 10 MB gets 413', async () => {
    const res = await upload('/api/images/upload', 10 * 1024 * 1024 + 1, 'image/png', 'big.png')
    assert.equal(res.status, 413)
})

test('a non-image file gets 400', async () => {
    const res = await upload('/api/images/upload', 10, 'text/html', 'page.html')
    assert.equal(res.status, 400)
})

test('the Excel upload keeps its own larger limit', async () => {
    const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    // Over the image limit, under the spreadsheet one: multer accepts it, so the 413 never comes.
    const res = await upload('/api/admin/variant/bulk-import', 11 * 1024 * 1024, xlsx, 'variants.xlsx')
    assert.notEqual(res.status, 413)
    const tooBig = await upload('/api/admin/variant/bulk-import', 20 * 1024 * 1024 + 1, xlsx, 'variants.xlsx')
    assert.equal(tooBig.status, 413)
})
