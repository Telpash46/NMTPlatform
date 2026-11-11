const express = require("express");
const router = express.Router();

const { login, loginWithGoogle, googleConfig } = require("../controllers/authController");

router.post("/login", login);
router.post("/login/google", loginWithGoogle);
router.get("/auth/google-config", googleConfig);

module.exports = router;