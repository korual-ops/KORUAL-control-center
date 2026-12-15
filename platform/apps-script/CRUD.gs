/* KORUAL Sheets CRUD — the sheet is the operating truth, so a write must never
 * destroy a column the operator form does not fill.
 *
 * File names and function names here match the live Apps Script project
 * (`KORUAL Automation API`): the routing doPost lives in Code.gs and calls
 * `crudList_` / `crudCreate_` / `crudUpdate_` / `crudDelete_` below. Until
 * 2026-12-15 the live project had a second doPost in this file and a third in
 * ZZZ_API.gs, and only file order decided which one ran; the repository in turn
 * still used `listRecords_`-style names. Both sides now hold these two files and
 * nothing else, so deploying the repository reproduces the live API.
 *
 * The Products tab computes `예상순이익` with a formula (`=F2-E2-(F2*G2)`) and
 * stamps `수정일` on write. The operator BFF sends only the fields in its
 * allowlist, so a row built as `record[header] ?? ''` wrote an empty string into
 * the formula column: the new product row then showed no profit at all (or 0)
 * while every other row did. The row is now built by carrying the formula of the
 * first data row into the new row, with its row numbers shifted.
 *
 * `crudUpdate_` had the same defect in a quieter form: getValues() returns the
 * value a formula computed, not the formula, so writing the row back replaced
 * the formula with a frozen number. It now reads getFormulas() and keeps them.
 */

const CRUD_ENTITIES = {
  products: { sheet: 'Products', id: 'SKU' },
  orders: { sheet: 'Orders', id: '주문ID' },
  suppliers: { sheet: 'Suppliers', id: '공급처ID' }
};

function crudMeta_(payload) {
  const key = String((payload && payload.entity) || '').toLowerCase();
  if (!CRUD_ENTITIES[key]) throw new Error('unsupported_entity');
  return { key: key, sheet: CRUD_ENTITIES[key].sheet, id: CRUD_ENTITIES[key].id };
}

function crudTable_(name) {
  const sh = book_().getSheetByName(name);
  if (!sh) throw new Error(name + ' sheet not found');
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(function (v) { return String(v).trim(); });
  return { sh: sh, headers: headers };
}

function crudFind_(table, idHeader, id) {
  const index = table.headers.indexOf(idHeader);
  if (index < 0 || table.sh.getLastRow() < 2) return -1;
  const ids = table.sh.getRange(2, index + 1, table.sh.getLastRow() - 1, 1).getDisplayValues();
  const found = ids.findIndex(function (row) { return String(row[0]).trim() === id; });
  return found < 0 ? -1 : found + 2;
}

/* 목록은 id가 있는 행만, 소프트 삭제(삭제여부='Y')는 빼고 돌려준다. */
function crudList_(payload) {
  const meta = crudMeta_(payload);
  const table = crudTable_(meta.sheet);
  if (table.sh.getLastRow() < 2) return { ok: true, entity: meta.key, records: [] };
  const rows = table.sh.getRange(2, 1, table.sh.getLastRow() - 1, table.headers.length).getDisplayValues();
  const deleted = table.headers.indexOf('삭제여부');
  const idIndex = table.headers.indexOf(meta.id);
  const records = rows
    .filter(function (row) {
      if (idIndex < 0 ? !row.some(Boolean) : !String(row[idIndex] || '').trim()) return false;
      return deleted < 0 || String(row[deleted]).toUpperCase() !== 'Y';
    })
    .map(function (row) {
      const item = {};
      table.headers.forEach(function (header, i) { item[header] = row[i]; });
      return item;
    });
  return { ok: true, entity: meta.key, records: records };
}

/* Move a formula down by `delta` rows, touching only relative row references.
 * `'상품'!F2` moves; `$F$2` and `F$2` stay; text inside "..." is left alone. */
function shiftFormula_(formula, delta) {
  const text = String(formula || '');
  if (!delta || text.charAt(0) !== '=') return text;
  return text.replace(/("(?:[^"]|"")*")|(\$?[A-Z]{1,3}\$?)(\d+)/g, function (match, quoted, reference, row) {
    if (quoted) return quoted;
    if (reference.charAt(reference.length - 1) === '$') return match;
    const next = Number(row) + delta;
    return next < 1 ? match : reference + next;
  });
}

/* The first data row is the template for every formula column of this sheet. */
function formulasForRow_(table, targetRow) {
  const blank = table.headers.map(function () { return ''; });
  if (targetRow <= 2 || table.sh.getLastRow() < 2) return blank;
  return table.sh.getRange(2, 1, 1, table.headers.length).getFormulas()[0];
}

/* Only cells the caller left empty are filled, so an explicit value always wins
 * over a copied formula. */
function buildNewRow_(table, record, targetRow) {
  const formulas = formulasForRow_(table, targetRow);
  return table.headers.map(function (header, index) {
    if (header === '삭제여부') return 'N';
    if (header === '생성일' || header === '수정일') return new Date();
    if (header === '수정자') return 'KORUAL Platform';
    if (Object.prototype.hasOwnProperty.call(record, header)) return record[header];
    if (formulas[index]) return shiftFormula_(formulas[index], targetRow - 2);
    return '';
  });
}

function crudCreate_(payload) {
  const meta = crudMeta_(payload);
  const table = crudTable_(meta.sheet);
  const record = payload.record || {};
  const id = String(record[meta.id] || '').trim();
  if (!id) throw new Error('missing_id');
  if (crudFind_(table, meta.id, id) > 0) throw new Error('duplicate_id');
  const targetRow = Math.max(table.sh.getLastRow() + 1, 2);
  table.sh.appendRow(buildNewRow_(table, record, targetRow));
  crudAudit_('CREATE', meta.sheet, id, record);
  return { ok: true, entity: meta.key, id: id, row: targetRow };
}

function crudUpdate_(payload) {
  const meta = crudMeta_(payload);
  const table = crudTable_(meta.sheet);
  const record = payload.record || {};
  const id = String(payload.id || record[meta.id] || '').trim();
  const rowNo = crudFind_(table, meta.id, id);
  if (rowNo < 2) throw new Error('record_not_found');
  const current = table.sh.getRange(rowNo, 1, 1, table.headers.length).getValues()[0];
  const formulas = table.sh.getRange(rowNo, 1, 1, table.headers.length).getFormulas()[0];
  const next = table.headers.map(function (header, i) {
    if (header === meta.id) return current[i];
    if (header === '수정일') return Object.prototype.hasOwnProperty.call(record, header) ? record[header] : new Date();
    if (header === '수정자') return Object.prototype.hasOwnProperty.call(record, header) ? record[header] : 'KORUAL Platform';
    if (Object.prototype.hasOwnProperty.call(record, header)) return record[header];
    return formulas[i] ? formulas[i] : current[i];
  });
  table.sh.getRange(rowNo, 1, 1, next.length).setValues([next]);
  crudAudit_('UPDATE', meta.sheet, id, record);
  return { ok: true, entity: meta.key, id: id };
}

/* Soft delete: the row stays, 삭제여부='Y' hides it from crudList_, and
 * 수정일·수정자 record who removed it. */
function crudDelete_(payload) {
  const meta = crudMeta_(payload);
  const table = crudTable_(meta.sheet);
  const id = String(payload.id || '').trim();
  const rowNo = crudFind_(table, meta.id, id);
  if (rowNo < 2) throw new Error('record_not_found');
  const deleted = table.headers.indexOf('삭제여부');
  if (deleted < 0) throw new Error('delete_column_missing');
  table.sh.getRange(rowNo, deleted + 1).setValue('Y');
  const edited = table.headers.indexOf('수정일');
  if (edited >= 0) table.sh.getRange(rowNo, edited + 1).setValue(new Date());
  const editor = table.headers.indexOf('수정자');
  if (editor >= 0) table.sh.getRange(rowNo, editor + 1).setValue('KORUAL Platform');
  crudAudit_('DELETE', meta.sheet, id, { softDelete: true });
  return { ok: true, entity: meta.key, id: id, deleted: true };
}

/* The audit trail must never be the reason a write fails: a missing Audit_Log
 * tab is created when the runtime allows it, and any other audit problem is
 * swallowed after the row itself has already been written. */
function crudAudit_(action, sheet, id, detail) {
  try {
    const ss = book_();
    let sh = ss.getSheetByName('Audit_Log');
    if (!sh && typeof ss.insertSheet === 'function') {
      sh = ss.insertSheet('Audit_Log');
      sh.appendRow(['기록ID', '일시', '작업', '대상시트', '대상ID', '변경내용', '작업자']);
      sh.setFrozenRows(1);
    }
    if (sh) sh.appendRow([Utilities.getUuid(), new Date(), action, sheet, id, JSON.stringify(detail || {}), 'KORUAL Platform']);
  } catch (err) {
    // Audit is best effort; the record write above already happened.
  }
}
