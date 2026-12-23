const router = (module.exports = require('express').Router())

const authMiddleware = require("../middleware/auth");
const {getUserById} = require('../controller/userController')
const { User } = require('../db/models')
const { issuedBeforeCutoff } = require('../middleware/requireAuth')


// Check if the user is authenticated and return user details
//GET api/user/user-detail
router.get("/user-details", authMiddleware, async (req, res) => {
    const user = req.user

    try {

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        // Soft auth, so the global middleware does not check logout/reset; this route reads personal data.
        const stamp = await User.findByPk(user.id, { attributes: ['id', 'tokensValidAfter'] })
        if (issuedBeforeCutoff(user, stamp)) {
            return res.status(401).json({ message: "Invalid or expired token" });
        }

        const userObject = await getUserById(user.id)
        res.json({ userObject });

    } catch (error) {
        console.error("Error fetching user:", error);
        res.status(500).json({ message: "Error retrieving user data" });
    }
});

//update

//delete

//all


