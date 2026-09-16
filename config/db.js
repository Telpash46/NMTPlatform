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

  try {
    console.log("[db] Connecting to MongoDB…");
    await mongoose.connect(MONGODB_URI);
    const Session = require("../models/Session");
    await Session.createIndexes();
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
