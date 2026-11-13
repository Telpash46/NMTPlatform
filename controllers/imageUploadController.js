const crypto = require("crypto");
const UploadedImage = require("../models/UploadedImage");

/** Ліміт тіла запиту (Vercel дозволяє ~4,5 МБ). */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Тип визначаємо за сигнатурою файлу, а не за заголовком клієнта. SVG свідомо не приймаємо (XSS). */
function sniffType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.toString("latin1", 0, 3) === "GIF") return "image/gif";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** POST /admin/test-builder/images — тіло: «сирі» байти зображення. */
exports.uploadImage = async (req, res) => {
  try {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) {
      return res.status(400).json({ success: false, message: "Файл не передано" });
    }
    const contentType = sniffType(buf);
    if (!contentType) {
      return res.status(400).json({ success: false, message: "Підтримуються лише PNG, JPEG, GIF та WebP" });
    }
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    const url = `/uploads/${hash}`;

    // Той самий вміст уже завантажували — повторно використовуємо наявний запис.
    const existing = await UploadedImage.exists({ hash });
    if (existing) return res.json({ success: true, url, hash, reused: true });

    const originalName = String(req.get("X-File-Name") ? decodeURIComponent(req.get("X-File-Name")) : "").slice(0, 200);
    try {
      await UploadedImage.create({ hash, contentType, size: buf.length, data: buf, originalName });
    } catch (err) {
      // Гонка двох однакових завантажень: другий запис відхилить унікальний індекс.
      if (!(err && err.code === 11000)) throw err;
      return res.json({ success: true, url, hash, reused: true });
    }
    res.json({ success: true, url, hash, reused: false });
  } catch (err) {
    console.error("[uploadImage]", err);
    res.status(500).json({ success: false, message: "Не вдалося зберегти зображення" });
  }
};

/** GET /uploads/:hash — публічно (учні бачать картинки в тесті); адреса залежить від вмісту. */
exports.serveImage = async (req, res) => {
  try {
    const hash = String(req.params.hash || "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) return res.status(404).end();
    const img = await UploadedImage.findOne({ hash }).select("contentType data");
    if (!img) return res.status(404).end();
    res.set({
      "Content-Type": img.contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    res.send(img.data);
  } catch (err) {
    console.error("[serveImage]", err);
    res.status(500).end();
  }
};

exports.MAX_IMAGE_BYTES = MAX_IMAGE_BYTES;
