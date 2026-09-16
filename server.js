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

async function bootstrap() {
  await connectDB();
  await seedUsersFromJson();
  await seedSubjectsFromStructure();
  loadMergedQuestionBank();

  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  /** Dev cache disable */
  if (process.env.NODE_ENV !== "production") {
    app.use((req, res, next) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.set("Pragma", "no-cache");
      res.set("Expires", "0");
      next();
    });
  }

  app.get("/api/debug/questions", getDebugQuestions);
  app.get("/api/debug/block1", getDebugBlock1);

  const publicPath = path.join(__dirname, "public");
  /** Довідкові матеріали (HTML + PDF) лежать у docs/ref; посилання з test.html — /ref/... */
  const refMaterialsPath = path.join(__dirname, "docs", "ref");

  app.get("/test.html", (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.sendFile(path.join(publicPath, "test.html"));
  });

  const staticOpts = {
    setHeaders(res, filePath) {
      if (/\.(html|js|css|json)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      }
    },
  };

  /** Окремі заголовки для PDF у /ref — коректний показ у iframe в pdf-viewer */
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

  app.use("/images", express.static(path.join(publicPath, "images"), staticOpts));
  if (fs.existsSync(refMaterialsPath)) {
    console.log("[ref] Довідкові матеріали:", refMaterialsPath);
    app.use("/ref", express.static(refMaterialsPath, refStaticOpts));
  } else {
    console.warn("[ref] Каталог docs/ref не знайдено — посилання /ref/* не працюватимуть.");
  }
  const publicRefPath = path.join(publicPath, "ref");
  if (fs.existsSync(publicRefPath)) {
    console.log("[ref] Додатково (override):", publicRefPath);
    app.use("/ref", express.static(publicRefPath, refStaticOpts));
  }
  app.use(express.static(publicPath, staticOpts));

  app.get("/", (req, res) => {
    res.sendFile(path.join(publicPath, "index.html"));
  });

  app.use("/", authRoutes);
  app.use("/", questionRoutes);
  app.use("/", sessionRoutes);

  const port = Number(process.env.PORT) || 80;

  // =========================
  // 🔐 SSL CONFIG (HTTPS)
  // =========================

  const useSSL = process.env.SSL_ENABLED;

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

bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});