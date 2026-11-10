const mongoose = require("mongoose");

const MONGODB_URI = process.env.MONGODB_URI;

/**
 * Підключення до MongoDB через Mongoose. Викликати один раз при старті сервера.
 * @returns {Promise<typeof mongoose>}
 */
async function connectDB() {
  mongoose.set("strictQuery", true);

  if (!MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured. Add it to the deployment environment.");
  }

  // Уже підключені (теплий інстанс serverless) — нічого не робимо
  if (mongoose.connection.readyState === 1) return mongoose;

  try {
    console.log("[db] Connecting to MongoDB…");
    await mongoose.connect(MONGODB_URI, {
      // Швидкий фейл замість 30 с очікування, коли кластер недоступний
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 10,
      maxIdleTimeMS: 60000,
    });
    // Індекси у фоні, помилка не блокує старт
    const Session = require("../models/Session");
    const User = require("../models/User");
    Promise.all([Session.createIndexes(), User.createIndexes()]).catch((e) =>
      console.error("[db] createIndexes failed:", e.message || e)
    );
    console.log("[db] MongoDB connected successfully.");
    return mongoose;
  } catch (err) {
    console.error("[db] MongoDB connection failed:", err.message || err);
    throw err;
  }
}

mongoose.connection.on("disconnected", () => {
  console.warn("[db] Mongoose disconnected.");
});

mongoose.connection.on("error", (err) => {
  console.error("[db] MongoDB connection error:", err.message || err);
});

function disconnectDB() {
  return mongoose.disconnect();
}

module.exports = {
  MONGODB_URI,
  connectDB,
  disconnectDB,
};
