/* KORUAL platform page assembler — dependency-free (Node built-ins only).
 *
 * Source pages live in platform/src/pages/<name>.html and are assembled into
 * platform/dist/<name>.html by build.mjs. Two directives:
 *
 *   <!-- vars { ... } -->                optional JSON object at the top of a page
 *   <!-- include: partials/<file>.html -->  inline a partial (may nest)
 *
 * An include marker on its own line is replaced by that partial's text, which
 * may reference page variables as {{name}}. Unknown variables, invalid vars
 * JSON and includes that escape src/ throw, so a typo fails the build instead
 * of shipping a half-rendered page.
 *
 * CLI: node src/assemble.mjs [outDir]   (default: platform/dist)
 */
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PAGES_DIR = path.join(SRC_DIR, 'pages');
export const PARTIALS_DIR = path.join(SRC_DIR, 'partials');
export const SITE_ORIGIN = 'https://korual-control-center.vercel.app';

/* Defaults shared by every assembled page. A page's vars block overrides them. */
export const DEFAULT_VARS = Object.freeze({
  site: SITE_ORIGIN,
  termsCurrent: '',
  refundCurrent: '',
  privacyCurrent: '',
  footerContact: '문의: <a href="mailto:korual@naver.com">korual@naver.com</a> · <a href="tel:050713427713">0507-1342-7713</a>'
});

const VARS_BLOCK = /^\s*<!--\s*vars\s+([\s\S]*?)\s*-->\s*\r?\n?/;
const INCLUDE_LINE = /^[ \t]*<!--\s*include:\s*([A-Za-z0-9_./-]+)\s*-->[ \t]*\r?\n?/gm;
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const LEFTOVER_DIRECTIVE = /<!--\s*(?:include|vars)\b/;

/** Split an optional leading <!-- vars {json} --> block from the page body. */
export function splitVars(source) {
  const m = source.match(VARS_BLOCK);
  if (!m) return { vars: {}, body: source };
  let vars;
  try {
    vars = JSON.parse(m[1]);
  } catch (err) {
    throw new Error('assemble: invalid vars block: ' + err.message);
  }
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
    throw new Error('assemble: vars block must be a JSON object');
  }
  return { vars, body: source.slice(m[0].length) };
}

/** Replace {{name}} placeholders; an unknown name is an error, never '' . */
export function fillVars(text, vars) {
  return text.replace(PLACEHOLDER, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new Error('assemble: unknown variable {{' + name + '}}');
    }
    return String(vars[name]);
  });
}

/** Inline every <!-- include: ... --> marker relative to src/ (recursive). */
export async function expandIncludes(text, { srcDir = SRC_DIR, depth = 0 } = {}) {
  if (depth > 8) throw new Error('assemble: include nesting too deep');
  const marker = new RegExp(INCLUDE_LINE.source, 'gm');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(marker)) {
    out += text.slice(last, m.index);
    const rel = m[1];
    const file = path.resolve(srcDir, rel);
    if (file !== srcDir && !file.startsWith(srcDir + path.sep)) {
      throw new Error('assemble: include escapes src/: ' + rel);
    }
    const partial = await readFile(file, 'utf8');
    out += await expandIncludes(partial, { srcDir, depth: depth + 1 });
    last = m.index + m[0].length;
  }
  return out + text.slice(last);
}

/** Assemble one page's source text into a complete standalone HTML document. */
export async function assembleSource(source, { srcDir = SRC_DIR } = {}) {
  const { vars, body } = splitVars(source);
  const merged = { ...DEFAULT_VARS, ...vars };
  const expanded = await expandIncludes(body, { srcDir });
  const html = fillVars(expanded, merged);
  if (LEFTOVER_DIRECTIVE.test(html)) {
    throw new Error('assemble: unresolved directive left in output (include marker must sit on its own line)');
  }
  return html;
}

export async function assembleFile(file, opts = {}) {
  return assembleSource(await readFile(file, 'utf8'), opts);
}

/** Assemble every src/pages/*.html into outDir (same file names). */
export async function assemblePages({ pagesDir = PAGES_DIR, outDir, srcDir = SRC_DIR } = {}) {
  if (!outDir) throw new Error('assemble: outDir is required');
  const names = (await readdir(pagesDir)).filter((f) => f.endsWith('.html')).sort();
  await mkdir(outDir, { recursive: true });
  for (const name of names) {
    const html = await assembleFile(path.join(pagesDir, name), { srcDir });
    await writeFile(path.join(outDir, name), html);
  }
  return names;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] || path.join(SRC_DIR, '..', 'dist'));
  const written = await assemblePages({ outDir });
  console.log(`assemble: ${written.length} page(s) -> ${path.relative(process.cwd(), outDir) || '.'} (${written.join(', ')})`);
}
