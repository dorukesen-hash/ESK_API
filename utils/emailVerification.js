const jwt = require('jsonwebtoken')
const sendEmail = require('./sendEmail')

const TTL = '24h'

// A different key from the access token's, so a verification link can never
// be presented as a login cookie (both are JWTs carrying a user id).
const key = () => `${process.env.JWT_SECRET}:verify-email`

const createVerificationToken = (user) => jwt.sign({ id: user.id, email: user.email }, key(), { expiresIn: TTL })

// Returns { id, email } or null for a bad/expired token.
const readVerificationToken = (token) => {
    try {
        const { id, email } = jwt.verify(String(token || ''), key())
        return { id, email }
    } catch {
        return null
    }
}

const sendVerificationEmail = async (user) => {
    const frontendURL = process.env.FRONTEND_URL || 'http://localhost:3000'
    const verifyURL = `${frontendURL}/verify-email/${createVerificationToken(user)}`
    await sendEmail({
        email: user.email,
        subject: 'Verify your email',
        resetURL: verifyURL,
        username: user.name || 'there',
        message: `Confirm your email address: ${verifyURL}`,
    })
}

module.exports = { createVerificationToken, readVerificationToken, sendVerificationEmail }
