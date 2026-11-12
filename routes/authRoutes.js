const express = require("express");
const router = express.Router();

const { login, loginWithGoogle, googleConfig, me, logout } = require("../controllers/authController");
const { requireStaff } = require("../helpers/adminAuth");

router.post("/login", login);
router.post("/login/google", loginWithGoogle);
router.get("/auth/google-config", googleConfig);
router.get("/auth/me", requireStaff, me);
router.post("/logout", logout);

module.exports = router;