const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

/**
 * Обмеження невдалих спроб входу: ключ — IP + логін, тому учні за одним NAT школи не блокують одне одного.
 * Успішні входи не рахуються. Ліміт на інстанс (у serverless — приблизний, але відсікає підбір пароля).
 */
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_MAX_ATTEMPTS) || 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const login = String((req.body && (req.body.username || req.body.credential)) || "").trim().toLowerCase().slice(0, 100);
    return `${ipKeyGenerator(req.ip)}|${login}`;
  },
  handler: (req, res) =>
    res.status(429).json({ success: false, message: "Забагато невдалих спроб входу. Спробуйте за кілька хвилин." }),
});

module.exports = { loginLimiter };
