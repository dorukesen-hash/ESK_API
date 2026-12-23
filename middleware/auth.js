const jwt = require("jsonwebtoken");

const authMiddleware = async (req, res, next) => {
    const accessToken = req.cookies?.accessToken;

    // Login user with access token
    if (accessToken) {
        try {
            req.user = jwt.verify(accessToken, process.env.JWT_SECRET);
            console.log("Middleware: login with accessToken success!");
        } catch (error) {
            return res.status(401).json({ message: "Invalid or expired token" });
        }
    }

    next();
};

module.exports = authMiddleware;
