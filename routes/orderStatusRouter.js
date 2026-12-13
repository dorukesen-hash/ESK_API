const router = (module.exports = require('express').Router())
const { getOrderStatuses } = require('../controller/orderStatusController')

// GET /api/orderstatuses
router.get('/', async (req, res, next) => {
	try {
		const data = await getOrderStatuses()
		res.status(200).send(data)
	} catch (error) {
		next(error)
	}
})
