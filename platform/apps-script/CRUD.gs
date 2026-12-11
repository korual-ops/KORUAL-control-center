/* KORUAL Sheets CRUD — the sheet is the operating truth, so a write must never
 * destroy a column the operator form does not fill.
 *
 * The Products tab computes `예상순이익` with a formula (`=F2-E2-(F2*G2)`) and
 * stamps `수정일` on write. The operator BFF sends only the fields in its
 * allowlist, so a row built as `record[header] ?? ''` wrote an empty string into
 * the formula column: the new product row then showed no profit at all (or 0)
 * while every other row did. The row is now built by carrying the formula of the
 * first data row into the new row, with its row numbers shifted.
 *
 * `updateRecord_` had the same defect in a quieter form: getValues() returns the
 * value a formula computed, not the formula, so writing the row back replaced
 * the formula with a frozen number. It now reads getFormulas() and keeps them.
 */

const ENTITY_CONFIG = {
  products: { sheet: 'Products', id: 'SKU' }, orders: { sheet: 'Orders', id: '주문ID' }, suppliers: { sheet: 'Suppliers', id: '공급처ID' },
};
function entity_(payload) { const key = String(payload && payload.entity || '').toLowerCase(); if (!ENTITY_CONFIG[key]) throw new Error('unsupported_entity'); return { key, ...ENTITY_CONFIG[key] }; }
function table_(name) { const sheet = book_().getSheetByName(name); if (!sheet) throw new Error('sheet_not_found'); const headers = sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0].map(String); return { sheet, headers }; }
function findRow_(table, idHeader, id) { const index = table.headers.indexOf(idHeader); if (index < 0 || table.sheet.getLastRow() < 2) return -1; const values = table.sheet.getRange(2,index+1,table.sheet.getLastRow()-1,1).getDisplayValues(); const found = values.findIndex(row => String(row[0]).trim() === id); return found < 0 ? -1 : found + 2; }
function listRecords_(payload) { const meta=entity_(payload), table=table_(meta.sheet); if(table.sheet.getLastRow()<2)return{ok:true,records:[]}; const rows=table.sheet.getRange(2,1,table.sheet.getLastRow()-1,table.headers.length).getDisplayValues(); const deleted=table.headers.indexOf('삭제여부'), idIndex=table.headers.indexOf(meta.id); const records=rows.filter(row=>String(row[idIndex]||'').trim() && (deleted<0 || String(row[deleted]).toUpperCase()!=='Y')).map(row=>Object.fromEntries(table.headers.map((header,i)=>[header,row[i]]))); return{ok:true,entity:meta.key,records}; }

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

/* The first data row is the template for every formula column of this sheet.
 * Only cells the caller left empty are filled, so an explicit value always
 * wins over a copied formula. */
function formulasForRow_(table, targetRow) {
  const blank = table.headers.map(function () { return ''; });
  if (targetRow <= 2 || table.sheet.getLastRow() < 2) return blank;
  return table.sheet.getRange(2, 1, 1, table.headers.length).getFormulas()[0];
}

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

function createRecord_(payload) { const meta=entity_(payload),table=table_(meta.sheet),record=payload.record||{},id=String(record[meta.id]||'').trim(); if(!id)throw new Error('missing_id'); if(findRow_(table,meta.id,id)>0)throw new Error('duplicate_id'); const targetRow=Math.max(table.sheet.getLastRow()+1,2); table.sheet.appendRow(buildNewRow_(table,record,targetRow)); audit_('CREATE',meta.sheet,id,record); return{ok:true,id,row:targetRow}; }

function updateRecord_(payload) { const meta=entity_(payload),table=table_(meta.sheet),record=payload.record||{},id=String(payload.id||record[meta.id]||''),row=findRow_(table,meta.id,id); if(row<2)throw new Error('record_not_found'); const current=table.sheet.getRange(row,1,1,table.headers.length).getValues()[0]; const formulas=table.sheet.getRange(row,1,1,table.headers.length).getFormulas()[0]; const next=table.headers.map((header,i)=>header===meta.id?current[i]:header==='수정일'?(Object.prototype.hasOwnProperty.call(record,header)?record[header]:new Date()):header==='수정자'?(Object.prototype.hasOwnProperty.call(record,header)?record[header]:'KORUAL Platform'):Object.prototype.hasOwnProperty.call(record,header)?record[header]:formulas[i]?formulas[i]:current[i]); table.sheet.getRange(row,1,1,next.length).setValues([next]); audit_('UPDATE',meta.sheet,id,record); return{ok:true,id}; }
function deleteRecord_(payload) { const meta=entity_(payload),table=table_(meta.sheet),id=String(payload.id||''),row=findRow_(table,meta.id,id),index=table.headers.indexOf('삭제여부'); if(row<2)throw new Error('record_not_found'); if(index<0)throw new Error('delete_column_missing'); table.sheet.getRange(row,index+1).setValue('Y'); audit_('DELETE',meta.sheet,id,{softDelete:true}); return{ok:true,id,deleted:true}; }
function audit_(action,sheet,id,detail) { const log=book_().getSheetByName('Audit_Log'); if(log)log.appendRow([Utilities.getUuid(),new Date(),action,sheet,id,JSON.stringify(detail||{}),'KORUAL Platform']); }
