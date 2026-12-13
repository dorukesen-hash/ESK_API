const router = (module.exports = require('express').Router())
const AppError = require('../utils/appError')
const { getVariant, getVariantByIdList } = require('../controller/variantController')

const requireAuth = require('../middleware/requireAuth')
const requireAdmin = require('../middleware/requireAdmin')


// Get variant
// GET /api/variant/:id
router.get('/:id', async (req, res, next) => {
	try {
		const { id } = req.params
		// Non-numeric ids would make Postgres throw (500); treat them as not found.
		const data = /^\d+$/.test(id) && (await getVariant(id, req.user))
		if (!data) throw new AppError('Variant not found.', 404)
		res.status(200).json(data)
	} catch (error) {
		next(error)
	}
})
// Get variants
// GET /api/variant/id-list
router.post('/id-list', async (req, res, next) => {
	const { ids } = req.body
	try {
		const data = await getVariantByIdList(ids, req.user)
		if(data){
			res.status(200).json(data)
		}
	} catch (error) {
		next(error)
	}
})
