/**
 * Кеш відповідей адмінки на боці Vercel (Vercel Runtime Cache, @vercel/functions).
 * Спільний для викликів функцій у регіоні, живе поза БД: відповідь віддається без звернення до MongoDB.
 * Скидається за тегом одразу, як у БД щось змінилось (див. bumpRev у helpers/adminStats.js).
 *
 * Якщо пакет недоступний:
 *  - локально (не Vercel) — простий кеш у пам'яті процесу (один процес, тож інвалідація коректна);
 *  - на Vercel без пакета — кеш вимкнено (працює лише кеш за ревізією в БД).
 */
const TAG = "admin-data";
const TTL_SECONDS = 60 * 60; // страховка: навіть без змін кеш не живе довше години

let vercelCache = null;
try {
  const { getCache } = require("@vercel/functions");
  if (typeof getCache === "function") vercelCache = getCache();
} catch (_) {
  vercelCache = null;
}

const onVercel = !!process.env.VERCEL;
const mem = new Map(); // key -> { value, exp }

async function rcGet(key) {
  try {
    if (vercelCache) {
      const v = await vercelCache.get(key);
      return v == null ? null : v;
    }
    if (!onVercel) {
      const hit = mem.get(key);
      if (hit && hit.exp > Date.now()) return hit.value;
      mem.delete(key);
    }
  } catch (e) {
    console.error("[runtimeCache] get failed:", e.message);
  }
  return null;
}

async function rcSet(key, value) {
  try {
    if (vercelCache) {
      await vercelCache.set(key, value, { ttl: TTL_SECONDS, tags: [TAG] });
    } else if (!onVercel) {
      mem.set(key, { value, exp: Date.now() + TTL_SECONDS * 1000 });
    }
  } catch (e) {
    console.error("[runtimeCache] set failed:", e.message);
  }
}

/** Скинути весь кеш адмінки (після зміни даних). */
async function rcInvalidate() {
  mem.clear();
  try {
    if (vercelCache && typeof vercelCache.expireTag === "function") await vercelCache.expireTag(TAG);
  } catch (e) {
    console.error("[runtimeCache] expireTag failed:", e.message);
  }
}

module.exports = { rcGet, rcSet, rcInvalidate };
