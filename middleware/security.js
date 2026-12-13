// This API only serves JSON and PDFs, so a handful of fixed headers covers
// what helmet would set for it.
const securityHeaders = (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains')
    next()
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// CSRF guard. The auth cookies are SameSite=None in production (the front
// ends live on other domains), so a page on any site could otherwise make a
// logged-in admin's browser send refunds or create discount codes. Browsers
// always attach Origin to cross-site state-changing requests; requests with
// no Origin at all (curl, server-to-server) carry no victim's cookies.
const requireTrustedOrigin = (allowedOrigins) => {
    const allowed = new Set(allowedOrigins)
    return (req, res, next) => {
        const origin = req.headers.origin
        if (SAFE_METHODS.has(req.method) || !origin || allowed.has(origin)) return next()
        return res.status(403).json({ message: 'Request origin not allowed.' })
    }
}

module.exports = { securityHeaders, requireTrustedOrigin }
