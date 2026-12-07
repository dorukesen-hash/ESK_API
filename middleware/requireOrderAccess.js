const { Order } = require('../db/models')
const isAdminUser = require('../utils/isAdminUser')

// Runs after requireAuth. Lets through the order's owner or an admin; anyone
// else gets 404 (not 403) so sequential order ids can't be probed for existence.
const requireOrderAccess = async (req, res, next) => {
  try {
    const order = await Order.findByPk(req.params.orderId, { attributes: ['id', 'userId'] })
    if (!order) return res.status(404).json({ message: 'Order not found.' })
    if (order.userId === req.user.id) return next()
    if (await isAdminUser(req.user.id)) return next()
    return res.status(404).json({ message: 'Order not found.' })
  } catch (error) {
    next(error)
  }
}

module.exports = requireOrderAccess
