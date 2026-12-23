require('dotenv').config()

const sequelize = require('sequelize')
const name = process.env.DATABASE_NAME
const url = process.env.DATABASE_URL
// const config = require(__dirname + '/../util/config.json')['dbconfig']
// const config = {
//     username: process.env.DATABASE_USER,
//     password: process.env.DATABASE_PASSWORD,
//     database: process.env.DATABASE_NAME,
//     host: process.env.DATABASE_HOST,
//     port: process.env.DATABASE_PORT,
//     dialect: 'postgres',
// }
// create the database instance
const db = (module.exports = new sequelize(url, {
    // ...config,
    logging: false, // export DEBUG=sql in the environment to get SQL queries
    define: {
        underscored: true, // use snake_case rather than camelCase column names
        freezeTableName: true, // don't change table names from the one specified
        timestamps: true, // automatically include timestamp columns,
        // charset: 'utf8',
        // dialectOptions: {
        //     collate: 'utf8_general_ci',
    },
}))
// pull in our models
require('./models')
// db.sync() creates missing tables but never adds a column to an existing
// one. Each entry is added on first start, with an optional one-time backfill.
// shortcut: hand-written column steps; move to real migrations (roadmap 6.2) before this list grows.
const NEW_COLUMNS = [
    // Existing accounts count as verified, so nobody is locked out by the new rule.
    { table: 'user', column: 'email_verified_at', type: 'TIMESTAMP WITH TIME ZONE', backfill: 'UPDATE "user" SET "email_verified_at" = NOW()' },
    { table: 'variant', column: 'stock_quantity', type: 'INTEGER' },
    // NULL until the first logout/reset, so every existing session keeps working.
    { table: 'user', column: 'tokens_valid_after', type: 'TIMESTAMP WITH TIME ZONE' },
]

async function ensureColumns() {
    for (const { table, column, type, backfill } of NEW_COLUMNS) {
        const [rows] = await db.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = :table AND column_name = :column`,
            { replacements: { table, column } }
        )
        if (rows.length > 0) continue
        await db.transaction(async (transaction) => {
            await db.query(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${type}`, { transaction })
            if (backfill) await db.query(backfill, { transaction })
        })
        console.log(`Added ${table}.${column}`)
    }
}

// Two orders must never share a number. Duplicates already in the table are
// reported instead of thrown: a failed sync stops the server on deploy.
// shortcut: index skipped while duplicates exist; renumber them by hand, the next start adds it.
async function ensureOrderNumberIndex() {
    const [dupes] = await db.query(
        `SELECT order_number, COUNT(*) AS count FROM "order" WHERE order_number IS NOT NULL GROUP BY order_number HAVING COUNT(*) > 1`
    )
    if (dupes.length > 0) {
        console.error(`Unique index on order.order_number NOT created; duplicate order numbers: ${dupes.map((d) => `${d.order_number} (x${d.count})`).join(', ')}`)
        return
    }
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS "order_order_number_unique" ON "order" ("order_number")`)
}
db.ensureOrderNumberIndex = ensureOrderNumberIndex

//connection open
function sync(force = false) {
    console.log('db sync param:force ', force)
    // console.log('db password ', config.password);
    // console.log('db process.env.DATAAPI_DB_PASS ', process.env.DATAAPI_DB_PASS);

    return db
        .sync({ force })
        .then(() => console.log(`Synced models to db`, name))
        .then(ensureColumns)
        .then(ensureOrderNumberIndex)
        // Resolves to whether it worked: index.js stops the server on false,
        // while tests that merely load the models are not killed by it.
        .then(() => true)
        .catch((fail) => {
            console.error('Database sync failed:', fail)
            return false
        })
}

db.didSync = sync()
