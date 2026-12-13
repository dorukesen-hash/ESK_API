const { ShipFromAddress } = require('../db/models')
const AppError = require('../utils/appError')

// Used until an admin saves the first address.
const FALLBACK = {
    addressLine: process.env.SHIP_FROM_ADDRESS || '11514 Pagemill Rd',
    city: process.env.SHIP_FROM_CITY || 'Dallas',
    state: process.env.SHIP_FROM_STATE || 'TX',
    zip: process.env.SHIP_FROM_ZIP || '75082',
}

// Returns the cleaned fields or throws a 400 naming the first bad one.
const validateShipFrom = (data) => {
    const clean = {
        name: String(data?.name ?? '').trim(),
        addressLine: String(data?.addressLine ?? '').trim(),
        city: String(data?.city ?? '').trim(),
        state: String(data?.state ?? '').trim().toUpperCase(),
        zip: String(data?.zip ?? '').trim(),
    }
    if (!clean.name) throw new AppError('Name is required.', 400)
    if (!clean.addressLine) throw new AppError('Address is required.', 400)
    if (!clean.city) throw new AppError('City is required.', 400)
    if (!/^[A-Z]{2}$/.test(clean.state)) throw new AppError('State must be a 2-letter code.', 400)
    if (!/^\d{5}(-\d{4})?$/.test(clean.zip)) throw new AppError('ZIP must be 5 digits.', 400)
    return clean
}

const listShipFrom = () => ShipFromAddress.findAll({ order: [['isDefault', 'DESC'], ['name', 'ASC']] })

const createShipFrom = async (data) => {
    const clean = validateShipFrom(data)
    // The first address saved is the one rates are quoted from.
    const isDefault = (await ShipFromAddress.count()) === 0
    return ShipFromAddress.create({ ...clean, isDefault })
}

const findOrThrow = async (id) => {
    const row = await ShipFromAddress.findByPk(id)
    if (!row) throw new AppError('Address not found.', 404)
    return row
}

const updateShipFrom = async (id, data) => {
    const row = await findOrThrow(id)
    return row.update(validateShipFrom(data))
}

const setDefaultShipFrom = async (id) => {
    const row = await findOrThrow(id)
    await ShipFromAddress.sequelize.transaction(async (transaction) => {
        await ShipFromAddress.update({ isDefault: false }, { where: {}, transaction })
        await row.update({ isDefault: true }, { transaction })
    })
    return row
}

const deleteShipFrom = async (id) => {
    const row = await findOrThrow(id)
    if (row.isDefault && (await ShipFromAddress.count()) > 1) {
        throw new AppError('Choose another default address before deleting this one.', 400)
    }
    await row.destroy()
    return { deleted: true }
}

// The address shipping rates are quoted from right now.
// Never throws: the rate endpoints call it outside their own error handling.
const getActiveShipFrom = async () => {
    try {
        const row = await ShipFromAddress.findOne({ where: { isDefault: true } })
        return row ? { addressLine: row.addressLine, city: row.city, state: row.state, zip: row.zip.slice(0, 5) } : FALLBACK
    } catch (err) {
        console.error('Failed to load ship-from address:', err.message)
        return FALLBACK
    }
}

module.exports = {
    validateShipFrom, listShipFrom, createShipFrom, updateShipFrom, setDefaultShipFrom, deleteShipFrom, getActiveShipFrom,
}
