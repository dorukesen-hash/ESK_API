require('dotenv').config()

const app = require('./app')

const PORT = process.env.PORT || 8000

// Express 4 does not catch a rejected async route handler; without this, one
// such bug in any route stops the whole API for every visitor.
process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection:', reason)
})


// Settles paid checkouts whose webhook was missed and removes abandoned ones.
const { sweepPendingOrders } = require('./controller/checkoutController')
const sweep = () => sweepPendingOrders().catch((err) => console.error('Pending checkout sweep failed:', err.message))
// Missing tables or columns would fail request after request: stop instead.
require('./db').didSync.then((synced) => (synced ? sweep() : process.exit(1)))
setInterval(sweep, 5 * 60 * 1000).unref()

app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`App listening on port ${PORT}!`)
})

module.exports = app