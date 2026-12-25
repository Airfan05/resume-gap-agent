import { extractText } from 'unpdf';
import { unzipSync } from 'fflate';

const MIN_CHARS = 80;
const DOCX_MAX_BYTES = 20 * 1024 * 1024;
const UPLOAD_HINT = 'Upload a PDF, DOCX, TXT or MD.';

export class ExtractError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExtractError';
  }
}

function extensionOf(filename) {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
};

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function docxToText(xml) {
  const raw = xml
    .replace(/<w:tab\s*\/>/g, '\t')
    .replace(/<w:br\s*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(raw).replace(/\n{3,}/g, '\n\n').trim();
}

export function htmlToText(html) {
  const text = String(html ?? '')
    .replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6]|div|tr|ul|ol|table|thead|tbody)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');

  return decodeEntities(text)
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractResume(buffer, filename) {
  const name = String(filename ?? '');
  const ext = extensionOf(name);
  // unpdf refuses a Node Buffer by name, so copy every view into a plain Uint8Array.
  const bytes = ArrayBuffer.isView(buffer) ? Uint8Array.from(buffer) : new Uint8Array(buffer);
  let text;

  if (ext === 'pdf') {
    try {
      ({ text } = await extractText(bytes, { mergePages: true }));
    } catch {
      throw new ExtractError(
        `Could not read ${name}. If it is password-protected, remove the password and try again.`
      );
    }
  } else if (ext === 'docx') {
    try {
      // Only one part is needed, and a DOCX cannot expand past 20 MB of useful
      // text. A zip bomb with a lying header is still bounded by this check.
      const files = unzipSync(bytes, {
        filter: (file) => file.name === 'word/document.xml' && file.originalSize <= DOCX_MAX_BYTES
      });
      const xml = files['word/document.xml'];
      if (!xml || xml.length > DOCX_MAX_BYTES) {
        throw new ExtractError(`Could not read any text from ${name}. The DOCX may be password-protected or unusually large.`);
      }
      text = docxToText(new TextDecoder().decode(xml));
    } catch (err) {
      if (err instanceof ExtractError) throw err;
      throw new ExtractError(`Could not read ${name}. The file may be damaged.`);
    }
  } else if (ext === 'txt' || ext === 'md') {
    text = new TextDecoder().decode(bytes);
  } else if (ext === '') {
    throw new ExtractError(`Could not tell the file type. ${UPLOAD_HINT}`);
  } else {
    throw new ExtractError(`Unsupported file type: ${ext}. ${UPLOAD_HINT}`);
  }

  if (text.replace(/\s/g, '').length < MIN_CHARS) {
    throw new ExtractError(
      `Could not read any text from ${name}. If it is a scanned PDF, paste the text instead.`
    );
  }

  return { text, name };
}
