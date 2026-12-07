const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const http = require("http");
const https = require("https");

const { connectDB } = require("./config/db");
const { seedUsersFromJson } = require("./helpers/seedUsersFromJson");
const { seedSubjectsFromStructure } = require("./helpers/seedSubjectsFromStructure");
const { loadMergedQuestionBank } = require("./helpers/questionBankLoader");

const authRoutes = require("./routes/authRoutes");
const questionRoutes = require("./routes/questionRoutes");
const sessionRoutes = require("./routes/sessionRoutes");
const { getDebugQuestions, getDebugBlock1 } = require("./routes/debugRoutes");

let appPromise;

function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  if (process.env.NODE_ENV !== "production") {
    app.use((req, res, next) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.set("Pragma", "no-cache");
      res.set("Expires", "0");
      next();
    });
  }

  // повертають питання разом із правильними відповідями — лише для адмінки з правом «Створення тестів»
  const { requireStaff, can } = require("./helpers/adminAuth");
  app.get("/api/debug/questions", requireStaff, can("tests"), getDebugQuestions);
  app.get("/api/debug/block1", requireStaff, can("tests"), getDebugBlock1);

  const publicPath = path.join(__dirname, "public");
  const refMaterialsPath = path.join(__dirname, "docs", "ref");

  app.get("/test.html", (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.sendFile(path.join(publicPath, "test.html"));
  });

  app.get("/admin", (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.sendFile(path.join(publicPath, "admin.html"));
  });

  const staticOpts = {
    setHeaders(res, filePath) {
      if (/\.(html|js|css|json)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      }
    },
  };

  const refStaticOpts = {
    setHeaders(res, filePath) {
      if (/\.(html|js|css|json)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      }
      if (/\.pdf$/i.test(filePath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="${path.basename(filePath)}"`);
      }
    },
  };

  app.get("/uploads/:hash", require("./controllers/imageUploadController").serveImage);
  app.use("/images", express.static(path.join(publicPath, "images"), staticOpts));
  if (fs.existsSync(refMaterialsPath)) {
    app.use("/ref", express.static(refMaterialsPath, refStaticOpts));
  }
  const publicRefPath = path.join(publicPath, "ref");
  if (fs.existsSync(publicRefPath)) {
    app.use("/ref", express.static(publicRefPath, refStaticOpts));
  }
  app.use(express.static(publicPath, staticOpts));

  app.get("/", (req, res) => {
    res.sendFile(path.join(publicPath, "index.html"));
  });

  app.use("/", authRoutes);
  app.use("/", questionRoutes);
  app.use("/", sessionRoutes);

  return app;
}

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      await connectDB();
      loadMergedQuestionBank();
      // Період за замовчуванням + прив'язка старих даних (у фоні)
      require("./helpers/periods").ensureDefaultPeriod().catch((e) => console.error("[periods] ensure failed:", e.message));
      // Сід даних — у фоні, щоб не затримувати перший запит після холодного старту
      Promise.resolve()
        .then(() => seedUsersFromJson())
        .then(() => require("./helpers/migratePasswords").migrateLegacyPasswords())
        .then(() => seedSubjectsFromStructure())
        .then(() => require("./helpers/adminAuth").ensureOwner())
        .catch((e) => console.error("[seed] failed:", e.message || e));
      return createApp();
    })();
    // Якщо підключення не вдалось — не кешуємо помилку, наступний запит спробує знову
    appPromise.catch(() => {
      appPromise = null;
    });
  }
  return appPromise;
}

async function bootstrap() {
  const app = await getApp();

  const port = Number(process.env.PORT) || 80;

  // =========================
  // 🔐 SSL CONFIG (HTTPS)
  // =========================

  const useSSL = String(process.env.SSL_ENABLED || "").toLowerCase() === "true";

  if (useSSL) {
    const sslOptions = {
      key: fs.readFileSync(process.env.SSL_KEY_PATH),
      cert: fs.readFileSync(process.env.SSL_CERT_PATH),
    };

    https.createServer(sslOptions, app).listen(port, () => {
      console.log(`HTTPS server started on port ${port}`);
    });
  } else {
    http.createServer(app).listen(port, () => {
      console.log(`HTTP server started on port ${port}`);
    });
  }
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = async (req, res) => {
  const app = await getApp();
  return app(req, res);
};
