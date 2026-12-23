const test = require('node:test')
const assert = require('node:assert/strict')

const db = require('./index')

async function runWith(duplicates) {
    await db.didSync // the startup sync must not run its own queries through the fake
    const statements = []
    const realQuery = db.query
    db.query = async (sql) => {
        statements.push(sql)
        return [/^SELECT/.test(sql) ? duplicates : []]
    }
    try {
        await db.ensureOrderNumberIndex()
    } finally {
        db.query = realQuery
    }
    return statements
}

test('duplicate order numbers are reported and the unique index is not created', async () => {
    const statements = await runWith([{ order_number: '1001', count: '2' }])
    assert.equal(statements.some((s) => /CREATE UNIQUE INDEX/.test(s)), false)
})

test('without duplicates the unique index on order_number is created', async () => {
    const statements = await runWith([])
    assert.ok(statements.includes('CREATE UNIQUE INDEX IF NOT EXISTS "order_order_number_unique" ON "order" ("order_number")'))
})
