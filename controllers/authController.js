/** Авторизація через колекцію User у MongoDB (не users.json). */
const User = require("../models/User");
const { getTestingOpen } = require("../helpers/examAccess");
const { normalizeComputerNumber, touchComputer, isComputerBlocked } = require("../helpers/computers");

const FORCE_VARIANT_2_LOGINS = new Set(["test"]);

exports.login = async (req, res) => {
  try {
    const { username, password, variant: variantBody } = req.body;
    const requestedVariant = Number(variantBody) === 2 ? 2 : 1;

    const login = String(username || "").trim().toLowerCase();
    const variant = FORCE_VARIANT_2_LOGINS.has(login) ? 2 : requestedVariant;
    const passwordText = String(password ?? "");
    if (!login) {
      return res.status(400).json({
        success: false,
        message: "Вкажіть логін і пароль",
      });
    }

    // Службовий вхід в адмінку без прив'язки до БД користувачів.
    if (login === "admin" && passwordText === "12345678") {
      return res.json({
        success: true,
        message: "Логін успішний",
        user: {
          id: "admin",
          username: "admin",
          name: "Адміністратор",
          surname: "",
          class: "",
          electiveSubject: "",
          role: "admin",
          variant,
        },
      });
    }

    const user = await User.findOne({
      login,
      password: passwordText,
      isActive: { $ne: false },
    }).lean();

    if (user) {
      const roleRaw = user.role && String(user.role).trim() !== "" ? user.role : "student";
      const roleNorm = String(roleRaw).trim().toLowerCase();
      const computerNumber = normalizeComputerNumber(req.body.computerNumber);
      if (roleNorm === "student" && computerNumber) {
        if (await isComputerBlocked(computerNumber)) {
          return res.status(403).json({
            success: false,
            message: `Комп'ютер № ${computerNumber} заблоковано адміністратором. Зверніться до організатора.`,
          });
        }
        touchComputer(computerNumber, req, {
          lastPage: "login",
          lastLogin: login,
          lastUserName: `${user.surname || ""} ${user.name || ""}`.trim(),
        })
          .then(() => require("../helpers/realtime").emitToAdmin("computer", { number: computerNumber }))
          .catch(() => {});
      }
      if (roleNorm === "student") {
        const open = await getTestingOpen();
        if (!open) {
          return res.status(403).json({
            success: false,
            message: "Тестування зараз закрито. Вхід для учнів недоступний до вказівки адміністратора.",
          });
        }
      }

      res.json({
        success: true,
        message: "Логін успішний",
        user: {
          id: user._id.toString(),
          username: login,
          name: user.name,
          surname: user.surname,
          class: user.class,
          electiveSubject: user.electiveSubject || "",
          role: roleRaw,
          variant,
        },
      });
    } else {
      res.status(401).json({
        success: false,
        message: "Невірний логін або пароль",
      });
    }
  } catch (err) {
    console.error("[login]", err);
    res.status(500).json({
      success: false,
      message: "Помилка сервера",
    });
  }
};
