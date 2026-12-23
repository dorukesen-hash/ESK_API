const jwt = require('jsonwebtoken')
const TOKEN_KEY = process.env.JWT_SECRET
const REF_TOKEN_KEY = process.env.JWT_REFRESH_SECRET

const generateTokens = (user) => {
    const token = jwt.sign(
        { id: user.id, email: user.email },
        TOKEN_KEY,
        { expiresIn: '1h' } // Access Token 1 hour
    );

    const reftoken = jwt.sign(
        { id: user.id },
        REF_TOKEN_KEY,
        { expiresIn: '7d' } // Refresh Token 7 days
    );

    return { token, reftoken };
};

const verifyToken = (reftoken) => {
    return jwt.verify(reftoken, REF_TOKEN_KEY)
}

module.exports = {
    generateTokens,
    verifyToken,
}