const test = require('node:test')
const assert = require('node:assert/strict')
const { validateShipFrom } = require('./shipFromController')

const valid = { name: ' Dallas dock ', addressLine: '11418 Chairman Drive', city: 'Dallas', state: 'tx', zip: '75243' }

test('validateShipFrom trims and upper-cases the state', () => {
    assert.deepEqual(validateShipFrom(valid), {
        name: 'Dallas dock', addressLine: '11418 Chairman Drive', city: 'Dallas', state: 'TX', zip: '75243',
    })
})

test('validateShipFrom refuses a bad state or ZIP with a 400', () => {
    for (const bad of [{ state: 'Texas' }, { zip: '7524' }, { name: '' }, { addressLine: ' ' }]) {
        assert.throws(() => validateShipFrom({ ...valid, ...bad }), (error) => error.statusCode === 400)
    }
})
