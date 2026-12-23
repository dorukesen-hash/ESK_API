const router = (module.exports = require("express").Router());
const bcrypt = require("bcryptjs");
const passport = require("passport");
const crypto = require("crypto");
const isProduction = process.env.NODE_ENV === 'production';
const { authLimiter, logoutLimiter, refreshLimiter } = require("../middleware/rateLimiters");
const MIN_PASSWORD_LENGTH = 8;
// Cost 10 like real hashes; compared against when the account does not exist.
const DUMMY_PASSWORD_HASH = "$2a$10$k3IKKP9mNCzzzB665ZlziOfqCBHHb/F5w7vD1ElAn9whpKIwIOjHC";
const { readVerificationToken, sendVerificationEmail } = require("../utils/emailVerification");

const {
  saveUser,
  getUserByEmail,
  updateUser,
  getUserById,
  getUserByReftoken,
  getUserBy,
  sendPasswordResetEmail,
} = require("../controller/userController");
const { ensureCustomerForUser } = require("../controller/customerController");
const {
  generateTokens,
  verifyToken,
} = require("../controller/tokenController");
const { issuedBeforeCutoff } = require("../middleware/requireAuth");
const validate = require("../middleware/validate");
const schemas = require("../middleware/requestSchemas");

//Register
//POST /api/auth/register
router.post("/register", authLimiter(), validate(schemas.register), async (req, res) => {
  try {
    const { email, password, name, surname } = req.body;
    if (!email || typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ message: `Email and a password of at least ${MIN_PASSWORD_LENGTH} characters are required.` });
    }
    //check if email exists
    const existingUser = await getUserByEmail(email);
    console.log("workflow here");
    if (existingUser)
      // Deliberately does NOT attach this password to the existing account,
      // even if it was created via Google and has no password yet -
      // registration is unauthenticated, so silently accepting a
      // stranger-supplied password here would let anyone take over an
      // account just by knowing its email. The secure way to add a
      // password to a Google-created account is the existing forgot-
      // password flow, which proves ownership of the email first.
      return res.status(400).json({
        message:
          "An account with this email already exists. Log in, or use \"Forgot your password?\" if you originally signed up with Google.",
      });

    //hash password
    const hashedPassword = await bcrypt.hash(password, 10);
    //save user object to DB
    const newUser = await saveUser({
      email,
      password: hashedPassword,
      name,
      surname,
    });
    await ensureCustomerForUser(newUser);

    // No session yet: the account works once the emailed link is opened.
    try {
      await sendVerificationEmail(newUser);
    } catch (err) {
      // The account exists; the login page offers "resend".
      console.error("Failed to send verification email:", err.message);
    }

    res.status(201).json({
      message: "Account created. Check your email to confirm your address.",
      verificationRequired: true,
    });
  } catch (error) {
    res.status(500).json({ message: "Error registering user" });
  }
});

// Login with Google (also registers if not)
// POST /api/auth/google
router.get(
  "/google",
  passport.authenticate("google", { scope: ["profile", "email"] })
);

// Google Callback Endpoint
// GET /api/auth/google/callback
router.get(
  "/google/callback",
  passport.authenticate("google", { session: false }),
  (req, res) => {
    // Extract tokens from the user object passed in done() from Google strategy
    const { token, reftoken } = req.user;
    const frontendURL = process.env.FRONTEND_URL;

    // Set tokens in HttpOnly cookies
    res.cookie("accessToken", token, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 60 * 60 * 1000, // 1 hour
    });

    res.cookie("refreshToken", reftoken, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });

    // Redirect to your frontend page or respond with a message
    res.redirect(`${frontendURL}/auth/profile`); // or res.json({ message: 'Login successful' });
  }
);

// Login
// POST /api/auth/login
router.post("/login", authLimiter(), validate(schemas.login), async (req, res) => {
  try {
    const { email, password } = req.body;
    // One message for every failure, so the response never says whether an
    // email is registered. Accounts without a password (guest checkout,
    // Google sign-up) and deactivated accounts cannot log in here.
    const invalid = () => res.status(400).json({ message: "Invalid email or password" });
    if (!email || typeof password !== "string") return invalid();
    const user = await getUserByEmail(email);
    // Always one bcrypt compare, so the response time does not say either.
    const isMatch = await bcrypt.compare(password, user?.password || DUMMY_PASSWORD_HASH);
    if (!user || !user.password || user.isActive === false || !isMatch) return invalid();
    // Only after the password matched, so this never confirms an account to a stranger.
    if (!user.emailVerifiedAt) {
      return res.status(403).json({
        code: "EMAIL_NOT_VERIFIED",
        message: "Please confirm your email address first. Check your inbox for the link.",
      });
    }

    // Generate new access and refresh tokens and update user
    const { token, reftoken } = generateTokens(user);
    const updatedUser = await updateUser(user.id, { token, reftoken });

    // Set tokens in HttpOnly cookies
    res.cookie("accessToken", token, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 60 * 60 * 1000, // 60 minutes
    });

    res.cookie("refreshToken", reftoken, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });

    // Admin kontrolü varsa ekstra cookie gönder
    if (user.isAdmin === "admin") {
      res.cookie("isAdmin", "admin", {
        httpOnly: true,
        secure: isProduction, // production ortamında true olacak
        sameSite: isProduction ? 'None' : 'Lax',
        maxAge: 60 * 60 * 1000,
      });
    }

    const safeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      surname: user.surname,
      address: user.address,
      phone: user.phone,
      dateOfBirth: user.dateOfBirth,
      isActive: user.isActive,
      isAuthenticated: user.isAuthenticated,
      isPaid: user.isPaid,
      isAdmin: user.isAdmin,
    };

    res.json({data: safeUser, message: "Login successful" });
  } catch (error) {
    res.status(500).json({ message: "Error logging in" });
  }
});

// Logout
// POST /api/auth/logout
router.post("/logout", logoutLimiter, async (req, res) => {
  try {
    // Revoke the stored tokens when we know who is logging out; the cookies
    // are cleared either way, so an expired session can still log out.
    // An expired access cookie leaves only the refresh cookie to say who it is.
    const userId = req.user?.id
      ?? (req.cookies?.refreshToken && (await getUserByReftoken(req.cookies.refreshToken))?.id);
    if (userId) {
      // Owner's rule: logout ends the sessions on every device.
      await updateUser(userId, { token: null, reftoken: null, tokensValidAfter: new Date() });
    }

    // Must repeat the attributes the cookies were set with, or the browser
    // keeps them.
    const cookieOptions = { httpOnly: true, secure: isProduction, sameSite: isProduction ? 'None' : 'Lax' };
    res.clearCookie("accessToken", cookieOptions);
    res.clearCookie("refreshToken", cookieOptions);
    res.clearCookie("isAdmin", cookieOptions);
    res.clearCookie("userCart");

    res.json({ message: "Logout successful!" });
  } catch (error) {
    res.status(500).json({ message: "Logout failed" });
  }
});

// Refresh token
// POST /api/auth/refresh-token
router.post("/refresh-token", refreshLimiter, async (req, res) => {
  try {
    const providedToken = req.cookies.refreshToken;
    if (!providedToken)
      return res.status(401).json({ message: "No token provided" });

    // Search for reftoken in DB
    const user = await getUserByReftoken(providedToken);
    if (!user)
      return res.status(403).json({ message: "No user with provided token" });
    if (user.isActive === false)
      return res.status(403).json({ message: "Account frozen, please contact support" });

    // Verify reftoken
    const verification = await verifyToken(providedToken);
    if (!verification || issuedBeforeCutoff(verification, user))
      return res.status(403).json({ message: "Verification failed" });

    // Generate new accessToken
    const { token, reftoken } = generateTokens(user);

    // save both tokens to DB
    const updatedUser = await updateUser(user.id, { token, reftoken });

    // Set tokens in HttpOnly cookies
    res.cookie("accessToken", token, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 59 * 60 * 1000, // 60 minutes
    });
    res.cookie("refreshToken", reftoken, {
      httpOnly: true,
      secure: isProduction, // production ortamında true olacak
      sameSite: isProduction ? 'None' : 'Lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });
    res.status(200).json({ message: "Tokens updated" });
  } catch (error) {
    res.status(500).json({ message: "Refresh token renewal failed" });
  }
});

// Email verification
// GET /api/auth/verification/:token

// Confirm an email address from the emailed link
// POST /api/auth/verify-email  { token }
router.post("/verify-email", authLimiter(), async (req, res) => {
  try {
    const claim = readVerificationToken(req.body?.token);
    const user = claim ? await getUserById(claim.id) : null;
    // The email check retires links sent before an address change.
    if (!user || user.email !== claim.email) {
      return res.status(400).json({ message: "This link is invalid or has expired." });
    }
    if (!user.emailVerifiedAt) {
      await updateUser(user.id, { emailVerifiedAt: new Date(), isActive: true });
    }
    return res.status(200).json({ message: "Email confirmed. You can log in now." });
  } catch (error) {
    return res.status(500).json({ message: "Email confirmation failed" });
  }
});

// Send the confirmation link again
// POST /api/auth/resend-verification  { email }
router.post("/resend-verification", authLimiter(), async (req, res) => {
  const genericMessage = "If that account still needs confirming, we have sent a new link.";
  try {
    const user = req.body?.email ? await getUserByEmail(req.body.email) : null;
    // Only real password accounts: guest-checkout rows have no password to log in with.
    if (user && user.password && !user.emailVerifiedAt) await sendVerificationEmail(user);
  } catch (err) {
    console.error("Failed to resend verification email:", err.message);
  }
  return res.status(200).json({ message: genericMessage });
});

// Forgot pasword
// POST /api/auth/forgot-password
router.post("/forgot-password", authLimiter(), validate(schemas.forgotPassword), async (req, res) => {
  const genericMessage = "If that email address is in our system, we have sent a link to reset your password.";
  try {
    const { email } = req.body;
    if (!email) return res.status(200).json({ message: genericMessage });

    const user = await getUserByEmail(email);
    if (!user) return res.status(200).json({ message: genericMessage });

    try {
      await sendPasswordResetEmail(user);
      console.log("Reset email sent to:", user.email);
    } catch (err) {
      console.error("Failed to send password reset email:", err);
      return res.status(200).json({ message: genericMessage });
    }

    return res.status(200).json({ message: genericMessage });
  } catch (error) {
    return res.status(200).json({ message: genericMessage });
  }
});

// Reset password
// POST /api/auth/reset-password/:token
router.post("/reset-password/:token", authLimiter(), validate(schemas.resetPassword), async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
    }

    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");
    const user = await getUserBy({ emailVerifyToken: hashedToken });
    if (!user || !user.emailVerifyTokenExpire || user.emailVerifyTokenExpire < new Date()) {
      return res.status(400).json({ message: "Token invalid or expired" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await updateUser(user.id, {
      password: hashedPassword,
      emailVerifyToken: null,
      emailVerifyTokenExpire: null,
      // The reset link arrived at this address, which proves it.
      emailVerifiedAt: user.emailVerifiedAt || new Date(),
      // An unconfirmed sign-up is inactive until confirmed - this confirms it.
      ...(user.emailVerifiedAt ? {} : { isActive: true }),
      // Whoever had a session before the reset loses it.
      token: null,
      reftoken: null,
      tokensValidAfter: new Date(),
    });

    return res.status(200).json({ message: "Password updated successfully" });
  } catch (error) {
    return res.status(500).json({ message: "Password reset failed" });
  }
});
