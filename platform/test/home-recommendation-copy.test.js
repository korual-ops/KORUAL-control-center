/* The home recommendation card must read as Korean.
 *
 * 2026-12-15: the card rendered English inside Korean sentences — the budget
 * summary said "50,000 KRW" and the provider line fell back to "Partner" when a
 * quote had no name. The translation layer cannot help here, because these are
 * literals written by site.js itself, so the check is on the copy the card is
 * built from: markup tags and the uppercase design labels are stripped, and
 * what is left must not contain an English word.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../site.js', import.meta.url), 'utf8');

/** renderHome()'s body: it owns everything the card shows. */
function renderHomeBody() {
  const start = source.indexOf('function renderHome(){');
  assert.ok(start > 0, 'renderHome() is still in site.js');
  const end = source.indexOf('function renderProfile(', start);
  assert.ok(end > start, 'renderHome() still ends where renderProfile() begins');
  return source.slice(start, end);
}

/** Uppercase kickers and the AI badge are the site's own marks, not copy. */
const DESIGN_LABELS = ['ATOMIC BUNDLE', 'REPEAT ENGINE', 'AI'];

test('the home recommendation card has no English literal left in it', () => {
  const body = renderHomeBody();
  const html = [...body.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1]).filter((text) => text.includes('<'));
  assert.ok(html.length > 0, 'the card is still built from HTML strings');

  const offenders = [];
  for (const literal of html) {
    let text = literal.replace(/<[^>]*>/g, ' ');
    for (const label of DESIGN_LABELS) text = text.split(label).join(' ');
    const word = text.match(/[A-Za-z]{2,}/);
    if (word) offenders.push(`${word[0]} in: ${literal.trim().slice(0, 90)}`);
  }
  assert.deepEqual(offenders, [], 'no English word is shown as card copy');
});

test('the card asks the language layer for the currency and the fallback name', () => {
  const body = renderHomeBody();
  assert.ok(body.includes("uiText('won','원')"), 'the budget summary uses 원, not a hardcoded KRW');
  assert.ok(!body.includes("' KRW'"), 'no hardcoded KRW unit');
  assert.ok(body.includes("uiText('partner','파트너')"), 'a nameless quote falls back to 파트너');
  assert.ok(!body.includes("||'Partner'"), 'no hardcoded English provider fallback');
});
