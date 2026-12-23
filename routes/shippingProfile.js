const { getShippingprofiles, saveShippingprofiles, editShippingprofiles, deleteShippingprofiles } = require('../controller/shippingProfile')
const AppError = require('../utils/appError')
const requireAuth = require('../middleware/requireAuth')
const isAdminUser = require('../utils/isAdminUser')
const validate = require('../middleware/validate')
const schemas = require('../middleware/requestSchemas')

const router = (module.exports = require('express').Router())

// GET /api/shippingprofiles/
router.get('/', requireAuth, async (req, res, next) => {
    try {
        const data = await getShippingprofiles(req.user.id)
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})

// Save shippingprofile
// POST /api/shippingprofiles/
router.post('/', requireAuth, validate(schemas.addressCreate), async (req, res, next) => {
    try {
        const { user, body } = req
        const data = await saveShippingprofiles({ user, body })
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})

// Update shippingprofile
// PUT /api/shippingprofiles/:id
router.put('/:id', requireAuth, validate(schemas.addressUpdate), async (req, res, next) => {
    try {
        const { id } = req.params
        if (!id) throw new AppError('No parameter found', 400)
        const isAdmin = await isAdminUser(req.user.id)
        const data = await editShippingprofiles({ id, userId: req.user.id, isAdmin, addressInfo: req.body })
        if (data === 1 || (Array.isArray(data) && data[0] === 1)) {
            res.status(200).send({ message: 'address update successful' })
        } else {
            res.status(404).send({ message: 'Update failed' })
        }
    } catch (error) {
        next(error)
    }
})

// Delete shippingprofile
// DELETE /api/shippingprofiles/:id
router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
        const { id } = req.params
        const isAdmin = await isAdminUser(req.user.id)
        await deleteShippingprofiles({ id, userId: req.user.id, isAdmin })
        res.status(200).send({ message: 'address delete successful' })
    } catch (error) {
        next(error)
    }
})
