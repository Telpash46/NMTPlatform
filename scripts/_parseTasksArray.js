/**
 * Витягує масив tasks з HTML сторінки тесту (Next.js RSC).
 * Очікується файл scripts/_bio_quiz_page.html (зберегти з
 * https://www.mathcorporation.com/quizzes/biology-nmt/testnmtbiology280226 ).
 *
 *   node scripts/_parseTasksArray.js  → scripts/_bio_tasks_raw.json
 */
const fs = require("fs");
const path = require("path");

const s = fs.readFileSync(path.join(__dirname, "_bio_quiz_page.html"), "utf8");

function isWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13;
}
function skipWs(s, i) {
  let x = i;
  while (x < s.length && isWs(s[x])) x += 1;
  return x;
}
function isEncodedStringEnd(s, i) {
  if (s.charCodeAt(i) !== 92 || s.charCodeAt(i + 1) !== 34) return false;
  let x = skipWs(s, i + 2);
  const c = s.charCodeAt(x);
  return c === 44 || c === 58 || c === 125 || c === 93;
}
function skipEncodedString(s, i) {
  if (s.charCodeAt(i) !== 92 || s.charCodeAt(i + 1) !== 34) throw new Error("skipEncodedString");
  let pos = i + 2;
  while (pos < s.length) {
    if (s.charCodeAt(pos) === 92 && s.charCodeAt(pos + 1) === 34) {
      if (isEncodedStringEnd(s, pos)) return pos + 2;
      pos += 2;
      continue;
    }
    pos += 1;
  }
  throw new Error("unterminated string");
}
function skipEncodedValue(s, i) {
  let x = skipWs(s, i);
  const c = s.charCodeAt(x);
  if (c === 123) return skipEncodedObject(s, x);
  if (c === 91) return skipEncodedArray(s, x);
  if (c === 92 && s.charCodeAt(x + 1) === 34) return skipEncodedString(s, x);
  if (c === 116 && s.slice(x, x + 4) === "true") return x + 4;
  if (c === 102 && s.slice(x, x + 5) === "false") return x + 5;
  if (c === 110 && s.slice(x, x + 4) === "null") return x + 4;
  let k = x + 1;
  while (k < s.length && /[0-9.eE+-]/.test(s[k])) k += 1;
  return k;
}
function skipEncodedObject(s, i) {
  let pos = i + 1;
  pos = skipWs(s, pos);
  if (s.charCodeAt(pos) === 125) return pos + 1;
  while (true) {
    pos = skipEncodedString(s, pos);
    pos = skipWs(s, pos);
    if (s.charCodeAt(pos) !== 58) throw new Error("expected :");
    pos = skipEncodedValue(s, pos + 1);
    pos = skipWs(s, pos);
    const c = s.charCodeAt(pos);
    if (c === 125) return pos + 1;
    if (c !== 44) throw new Error("expected , or }");
    pos = skipWs(s, pos + 1);
  }
}
function skipEncodedArray(s, i) {
  let pos = i + 1;
  pos = skipWs(s, pos);
  if (s.charCodeAt(pos) === 93) return pos + 1;
  while (true) {
    pos = skipEncodedValue(s, pos);
    pos = skipWs(s, pos);
    const c = s.charCodeAt(pos);
    if (c === 93) return pos + 1;
    if (c !== 44) throw new Error("expected , or ]");
    pos = skipWs(s, pos + 1);
  }
}

const needle =
  "," +
  String.fromCharCode(92) +
  '"' +
  "tasks" +
  String.fromCharCode(92) +
  '"' +
  ":["; // ,\"tasks\":[
const j = s.indexOf(needle);
console.log("needle idx", j);
if (j < 0) {
  process.exit(1);
}
const arrStart = j + needle.length - 1;
console.log("arrStart", arrStart, "char", JSON.stringify(s[arrStart]));

try {
  const arrEnd = skipEncodedArray(s, arrStart);
  console.log("arrEnd", arrEnd, "len", arrEnd - arrStart);
  const chunk = s.slice(arrStart, arrEnd);
  /** Two layers of \\"…\\" encoding in this payload */
  const dec = chunk
    .replace(/\\"/g, '"')
    .replace(/\\"/g, '"');
  const tasks = JSON.parse(dec);
  console.log("tasks.length", tasks.length);
  fs.writeFileSync(path.join(__dirname, "_bio_tasks_raw.json"), JSON.stringify(tasks, null, 2), "utf8");
  console.log("OK wrote _bio_tasks_raw.json");
} catch (e) {
  console.error(e);
  process.exit(1);
}
