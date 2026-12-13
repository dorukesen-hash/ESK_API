const jwt = require("jsonwebtoken");
const { User } = require("../db/models");

const requireAuth = async (req, res, next) => {
    const accessToken = req.cookies?.accessToken;

    // Check if access token exists
    if (!accessToken) {
        return res.status(401).json({ message: "Authentication required. Please log in." });
    }

    // Verify the token
    try {
        req.user = jwt.verify(accessToken, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(401).json({ message: "Invalid or expired token" });
    }

    // A still-valid token must not outlive a deactivated or deleted account.
    try {
        const user = await User.findByPk(req.user?.id);
        if (!user || user.isActive === false) {
            return res.status(401).json({ message: "Invalid or expired token" });
        }
        req.authUser = user; // reused by requireAdmin, saves a second lookup
    } catch (error) {
        return next(error);
    }

    console.log("Middleware: User authenticated successfully!");
    next();
};

module.exports = requireAuth;
