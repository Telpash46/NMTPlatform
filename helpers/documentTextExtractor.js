/**
 * Витягування тексту з DOCX / DOC / PDF без нових npm-залежностей.
 * DOCX читаємо як ZIP (word/document.xml), PDF — через pdftotext якщо він є,
 * інакше евристично з потоків content stream. .doc — через antiword/catdoc/libreoffice,
 * якщо їх немає — евристично з сирих байтів.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

const MAX_TEXT_CHARS = 1_500_000;
const MAX_INFLATE_BYTES = 16 * 1024 * 1024;
const CONVERTER_TIMEOUT_MS = 8_000;

function normalizeText(value) {
  return String(value || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/* ----------------------------- DOCX (ZIP) ----------------------------- */

function findEocd(buf) {
  const min = Math.max(0, buf.length - 66_000);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function readZipEntry(buf, wantedName) {
  const eocd = findEocd(buf);
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === wantedName) {
      if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) return null;
      const localNameLength = buf.readUInt16LE(localOffset + 26);
      const localExtraLength = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = buf.slice(start, start + compressedSize);
      if (method === 0) return data;
      if (method === 8) {
        try {
          return zlib.inflateRawSync(data, { maxOutputLength: MAX_INFLATE_BYTES });
        } catch {
          try {
            return zlib.inflateSync(data, { maxOutputLength: MAX_INFLATE_BYTES });
          } catch {
            return null;
          }
        }
      }
      return null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

function docxXmlToText(xml) {
  const clean = xml
    .replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/gi, "")
    .replace(/<w:delText\b[\s\S]*?<\/w:delText>/gi, "");
  const tokens = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>|<\/w:p\b>|<\/w:tc\b>|<\/w:tr\b>/gi;
  let out = "";
  let match;
  while ((match = tokens.exec(clean))) {
    const token = match[0];
    if (/^<w:t/i.test(token)) out += decodeXml(match[1]);
    else if (/^<w:tab/i.test(token)) out += "\t";
    else if (/^<w:br/i.test(token)) out += "\n";
    else if (/^<\/w:p/i.test(token)) out += "\n";
    else if (/^<\/w:tc/i.test(token)) out += " \t";
    else if (/^<\/w:tr/i.test(token)) out += "\n";
  }
  return normalizeText(out);
}

function extractDocx(buf) {
  const xml = readZipEntry(buf, "word/document.xml");
  if (!xml) return { text: "", warning: "Не вдалося знайти word/document.xml у DOCX" };
  const text = docxXmlToText(xml.toString("utf8"));
  if (!text) return { text: "", warning: "DOCX не містить тексту" };
  return { text, method: "docx" };
}

/* ------------------------------- PDF ---------------------------------- */

function pdfBytesToString(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return buf.slice(2).swap16().toString("utf16le");
  }
  return buf.toString("latin1");
}

function parsePdfLiteralString(content, start) {
  // start вказує на '('. Повертає { value, end }.
  let depth = 1;
  const bytes = [];
  for (let i = start + 1; i < content.length; i++) {
    const ch = content[i];
    if (ch === "\\") {
      const next = content[i + 1];
      if (next === undefined) break;
      const escapes = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
      if (Object.prototype.hasOwnProperty.call(escapes, next)) {
        bytes.push(escapes[next]);
        i += 1;
      } else if (/[0-7]/.test(next)) {
        let oct = "";
        for (let k = 0; k < 3 && /[0-7]/.test(content[i + k] || ""); k++) oct += content[i + k];
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length - 1;
      } else if (next === "\n") {
        i += 1;
      } else if (next === "\r") {
        i += content[i + 2] === "\n" ? 2 : 1;
      } else {
        bytes.push(next.charCodeAt(0) & 0xff);
        i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { value: pdfBytesToString(bytes), end: i + 1 };
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
  }
  return { value: "", end: content.length };
}

function parsePdfHexString(content, start) {
  const end = content.indexOf(">", start + 1);
  if (end < 0) return { value: "", end: content.length };
  const hex = content.slice(start + 1, end).replace(/\s+/g, "");
  const bytes = [];
  for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return { value: pdfBytesToString(bytes), end: end + 1 };
}

function textFromPdfContent(content) {
  const strings = [];
  let out = "";
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (ch === "(") {
      const parsed = parsePdfLiteralString(content, i);
      strings.push(parsed.value);
      i = parsed.end;
      continue;
    }
    if (ch === "<" && content[i + 1] !== "<") {
      const parsed = parsePdfHexString(content, i);
      strings.push(parsed.value);
      i = parsed.end;
      continue;
    }
    if (ch === "%") {
      while (i < content.length && content[i] !== "\n") i++;
      continue;
    }
    if (/[A-Za-z'"]/.test(ch)) {
      let op = "";
      while (i < content.length && /[A-Za-z'"]/.test(content[i])) op += content[i++];
      if (/^(Tj|TJ|'|\")$/.test(op)) {
        out += strings.join("");
      } else if (/^(T\*|Td|TD)$/.test(op)) {
        out += "\n";
      } else if (op === "ET") {
        out += "\n";
      }
      strings.length = 0;
      continue;
    }
    i++;
  }
  return out;
}

function extractPdfStreams(buf) {
  const latin = buf.toString("latin1");
  const re = /stream\r?\n/g;
  let match;
  let out = "";
  while ((match = re.exec(latin))) {
    const start = match.index + match[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    const raw = buf.slice(start, end);
    let decoded = null;
    try {
      decoded = zlib.inflateRawSync(raw, { maxOutputLength: MAX_INFLATE_BYTES }).toString("latin1");
    } catch {
      try {
        decoded = zlib.inflateSync(raw, { maxOutputLength: MAX_INFLATE_BYTES }).toString("latin1");
      } catch {
        decoded = raw.toString("latin1");
      }
    }
    // Шрифти й інші бінарні потоки теж можуть містити випадковий "BT".
    // Беремо тільки справжній текстовий потік: BT … ET + оператор виводу тексту.
    if (/\bBT\b[\s\S]*?\bET\b/.test(decoded) && /\b(?:Tj|TJ|'|\")\b/.test(decoded)) {
      out += textFromPdfContent(decoded) + "\n";
    }
    re.lastIndex = end + 9;
  }
  return out;
}

function tempFile(prefix, extension, buf) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nmt-import-"));
  const file = path.join(dir, `${prefix}.${extension}`);
  fs.writeFileSync(file, buf);
  return { dir, file };
}

function tryPdftotext(buf) {
  const { dir, file } = tempFile("input", "pdf", buf);
  try {
    const result = spawnSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
      encoding: "utf8",
      timeout: CONVERTER_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.status !== 0 || !result.stdout) return null;
    return normalizeText(result.stdout);
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

/** Відсікає випадкові бінарні дані, які інакше потрапляють у прев'ю як «питання». */
function hasBinaryGarbage(text) {
  const sample = String(text || "").slice(0, 5000);
  if (!sample) return true;
  let bad = 0;
  for (const ch of sample) {
    const code = ch.codePointAt(0);
    if ((code < 32 && ch !== "\n" && ch !== "\r" && ch !== "\t") || code === 0xfffd) bad += 1;
  }
  return bad / sample.length > 0.02;
}

function extractPdf(buf) {
  const text = tryPdftotext(buf);
  if (text && !hasBinaryGarbage(text)) return { text, method: "pdf-pdftotext" };
  const fallback = normalizeText(extractPdfStreams(buf));
  if (!fallback || hasBinaryGarbage(fallback)) {
    return {
      text: "",
      warning:
        "Не вдалося витягти текст із PDF без pdftotext. Збережіть документ як DOCX або TXT — тоді розбір буде точним.",
    };
  }
  const lineBreaks = (fallback.match(/\n/g) || []).length;
  const structureHint =
    fallback.length > 1000 && lineBreaks < 3
      ? " Схоже, рядки злиплися — для точного розбору збережіть файл як DOCX."
      : "";
  return {
    text: fallback,
    method: "pdf-heuristic",
    warning: "Текст витягнуто евристично — перевірте розділові знаки у прев'ю перед імпортом." + structureHint,
  };
}

/* -------------------------------- DOC --------------------------------- */

function runSimpleConverter(cmd, args, buf, extension) {
  const { dir, file } = tempFile("input", extension, buf);
  try {
    const result = spawnSync(cmd, [...args, file], {
      encoding: "utf8",
      timeout: CONVERTER_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.status !== 0 || !result.stdout) return null;
    return normalizeText(result.stdout);
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

function runLibreOffice(buf) {
  const { dir, file } = tempFile("input", "doc", buf);
  try {
    const result = spawnSync(
      "libreoffice",
      ["--headless", "--convert-to", "txt:Text", "--outdir", dir, file],
      { encoding: "utf8", timeout: CONVERTER_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
    );
    if (result.error || result.status !== 0) return null;
    const txt = path.join(dir, "input.txt");
    if (!fs.existsSync(txt)) return null;
    return normalizeText(fs.readFileSync(txt, "utf8"));
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

function decodeRtf(raw) {
  const text = raw
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCodePoint((Number(n) + 65536) % 65536))
    .replace(/\\[a-z]+-?\d*\s?/gi, "")
    .replace(/[{}]/g, "");
  return normalizeText(text);
}

function decodeFallbackText(buf) {
  let raw = "";
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) raw = buf.slice(2).toString("utf16le");
  else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) raw = buf.slice(2).swap16().toString("utf16le");
  else raw = buf.toString("utf8");
  if (/<html|<!doctype html/i.test(raw)) {
    raw = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
  }
  return normalizeText(raw);
}

function extractDoc(buf) {
  const converters = [
    ["antiword", [], "antiword"],
    ["catdoc", [], "catdoc"],
  ];
  for (const [cmd, args, method] of converters) {
    const text = runSimpleConverter(cmd, args, buf, "doc");
    if (text) return { text, method: `doc-${method}` };
  }
  const libre = runLibreOffice(buf);
  if (libre) return { text: libre, method: "doc-libreoffice" };

  const latin = buf.toString("latin1");
  if (/^\{\\rtf/i.test(latin)) {
    const text = decodeRtf(latin);
    if (text) return { text, method: "doc-rtf" };
  }
  const text = decodeFallbackText(buf);
  if (!text) return { text: "", warning: "Не вдалося витягти текст із DOC" };
  return {
    text,
    method: "doc-heuristic",
    warning: "Для точного читання .doc встановіть antiword/catdoc/LibreOffice або збережіть файл як DOCX.",
  };
}

/* ------------------------------- API ---------------------------------- */

/** @returns {{text:string, method:string, warning?:string}} */
function extractTextFromFile(buf, fileName) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { text: "", warning: "Файл порожній" };
  const name = String(fileName || "").toLowerCase();
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    const result = extractDocx(buf);
    if (result.text) return result;
    return { ...result, warning: result.warning || "Не вдалося прочитати DOCX" };
  }
  if (buf.slice(0, 5).toString("latin1") === "%PDF-") return extractPdf(buf);
  if (name.endsWith(".pdf")) return extractPdf(buf);
  return extractDoc(buf);
}

module.exports = {
  extractTextFromFile,
  MAX_TEXT_CHARS,
};
