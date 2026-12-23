const test = require('node:test')
const dbTest = require('./dbTest')
const assert = require('node:assert/strict')
const db = require('../db')
const { Variant } = require('../db/models')
const { reserveStock, releaseStock, takeStock } = require('./stock')

class Rollback extends Error {}

// Runs against the local database, inside a transaction that is rolled back.
const withVariant = async (status, run) => {
    await db.didSync
    await db.transaction(async (transaction) => {
        const variant = await Variant.create({ title: 'stock test', sku: 'STOCK-TEST', status, stock_quantity: 10 }, { transaction })
        const stock = async () => (await Variant.findByPk(variant.id, { transaction })).stock_quantity
        await run([{ variantId: variant.id, quantity: 3 }], stock, transaction)
        throw new Rollback()
    }).catch((err) => { if (!(err instanceof Rollback)) throw err })
}

for (const status of ['Available', 'Back Order']) {
    dbTest(`${status}: releasing puts back exactly what reserving or taking took out`, async () => {
        await withVariant(status, async (lines, stock, transaction) => {
            await reserveStock(lines, transaction)
            assert.equal(await stock(), 7)
            await releaseStock(lines, transaction)
            assert.equal(await stock(), 10)
            await takeStock(lines, transaction)
            assert.equal(await stock(), 7)
            await releaseStock(lines, transaction)
            assert.equal(await stock(), 10)
        })
    })
}

test.after(() => db.close())
