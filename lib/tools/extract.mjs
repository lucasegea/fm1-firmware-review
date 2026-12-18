// Text extraction for fetched pages (AC52). No DOM: a small, conservative tag stripper.
// Scripts, styles and comments are dropped; link targets are kept as "text (url)" so the
// model can follow them. The output is plain text and is wrapped as untrusted data by the caller.

export const MAX_PAGE_CHARS = 40000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return Object.hasOwn(ENTITIES, body.toLowerCase()) ? ENTITIES[body.toLowerCase()] : m;
  });
}

function absoluteHttp(href, base) {
  try {
    const u = new URL(decodeEntities(href), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

export function htmlToText(html, baseUrl) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, d, sq, bare, inner) => {
    const url = absoluteHttp(d ?? sq ?? bare ?? '', baseUrl);
    return url ? ` ${inner} (${url}) ` : ` ${inner} `;
  });
  s = s.replace(/<\/?(p|div|br|li|ul|ol|tr|table|h[1-6]|pre|section|article|header|footer|blockquote)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  return s
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @param {string} body
 * @param {string} contentType
 * @param {string} baseUrl
 * @returns {{text: string, cut: boolean}}
 */
export function extractText(body, contentType, baseUrl, maxChars = MAX_PAGE_CHARS) {
  const type = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  let text = type === 'text/html' || type === 'application/xhtml+xml' ? htmlToText(body, baseUrl) : body.replace(/\u0000/g, '');
  const cut = text.length > maxChars;
  if (cut) text = text.slice(0, maxChars);
  return { text, cut };
}
