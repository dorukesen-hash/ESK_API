const { User } = require('../db/models')

// Same rule requireAdmin enforces (legacy STRING column, exact value "admin"),
// for call sites that need "owner OR admin" rather than "admin only".
const isAdminUser = async (userId) => {
  if (!userId) return false
  const user = await User.findByPk(userId, { attributes: ['id', 'isAdmin'] })
  return Boolean(user && user.isAdmin === 'admin')
}

module.exports = isAdminUser
