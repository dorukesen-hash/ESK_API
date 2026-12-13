const requireAuth = require('./requireAuth')
const requireAdmin = require('./requireAdmin')

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// The catalog/reference routers keep public GETs and management writes in the
// same file. Reads stay open; every state-changing request needs an admin.
const requireAdminForWrites = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next()
  return requireAuth(req, res, (err) => (err ? next(err) : requireAdmin(req, res, next)))
}

module.exports = requireAdminForWrites
