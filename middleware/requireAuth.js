const jwt = require("jsonwebtoken");
const { User } = require("../db/models");

// Logout and password reset stamp tokensValidAfter; tokens signed before it are dead.
// iat has whole seconds, so a token from the cut-off's own second stays valid:
// a login right after a reset must work.
const issuedBeforeCutoff = (claims, user) =>
    user?.tokensValidAfter != null && claims.iat < Math.floor(new Date(user.tokensValidAfter).getTime() / 1000);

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
        if (!user || user.isActive === false || issuedBeforeCutoff(req.user, user)) {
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
module.exports.issuedBeforeCutoff = issuedBeforeCutoff;
