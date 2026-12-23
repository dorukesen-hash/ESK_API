// Refuses a request whose body does not match `schema` (zod) with
// 400 { message, errors: [{ field, message }] }. `message` is what the front
// ends already show. A valid body is passed on exactly as it came in: the
// parsed copy is not used, so unknown keys and the handlers' own checks stay.
const validate = (schema) => (req, res, next) => {
    const result = schema.safeParse(req.body ?? {})
    if (result.success) return next()
    const errors = result.error.issues.map((issue) => ({ field: issue.path.join('.') || 'body', message: issue.message }))
    return res.status(400).json({ message: errors[0].message, errors })
}

module.exports = validate
