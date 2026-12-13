const router = (module.exports = require('express').Router())
const { getCategories } = require('../controller/categoryController')
const AppError = require('../utils/appError')


// Description
// GET /api/category
router.get('/', async (req, res, next) => {
    try {
        const data = await getCategories()
        res.status(200).send(data)
    } catch (error) {
        next(error)
    }
})
