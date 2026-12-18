/* KORUAL 매크로 모듈 — 설치 없이 Google Sheets 안에서 도는 VBA 스타일 매크로.
 * 모든 쓰기는 이 프로젝트가 이미 쓰는 운영시트 v2의 허용된 탭에만 한다.
 */
const KORUAL_MACRO_VERSION = 'v1';

const KORUAL_MACROS = {
  dailySnapshot: {
    label: '오늘 Daily 스냅샷 갱신',
    description: '오늘의 주문·매출·공헌이익·품절·견적·콘텐츠·결정 대기를 Daily 탭에 기록(있으면 그 행을 갱신)',
    write: true
  },
  appendNote: {
    label: '메모 추가',
    description: 'Notes 탭에 날짜·출처·메모 한 줄 추가',
    write: true
  }
};

function listMacros_() {
  const macros = Object.keys(KORUAL_MACROS).map(function (name) {
    return {
      name: name,
      label: KORUAL_MACROS[name].label,
      description: KORUAL_MACROS[name].description,
      write: KORUAL_MACROS[name].write
    };
  });
  return { ok: true, version: KORUAL_MACRO_VERSION, macros: macros };
}

function runMacro_(payload) {
  const name = String((payload && payload.name) || '').trim();
  if (!name || !KORUAL_MACROS[name]) throw new Error('unknown_macro');
  if (name === 'dailySnapshot') return macroDailySnapshot_();
  if (name === 'appendNote') return macroAppendNote_(payload || {});
  throw new Error('unknown_macro');
}

function macroDailySnapshot_() {
  const report = summary_();
  const today = kstDate_(new Date());
  const ss = book_();

  const quotes = readTab_('Quotes');
  let openQuotes = 0;
  quotes.rows.forEach(function (row) {
    const status = String(pick_(quotes.headers, row, '상태') || '').trim();
    const code = String(pick_(quotes.headers, row, '견적코드') || pick_(quotes.headers, row, '요청코드') || pick_(quotes.headers, row, 'request_code') || '').trim();
    if (!code) return;
    if (/회신|완료|취소|거절|closed|done/i.test(status)) return;
    openQuotes += 1;
  });

  const content = readTab_('Content');
  let todayContent = 0;
  content.rows.forEach(function (row) {
    const d = kstDate_(pick_(content.headers, row, '날짜'));
    if (d === today) todayContent += 1;
  });

  const decisions = sheetCount_('Decisions');
  const values = {
    '주문건수': report.today.orders,
    '매출': report.today.sales,
    '공헌이익': report.today.margin,
    '품절SKU': report.soldOut.count,
    '미회신견적': openQuotes,
    '콘텐츠게시': todayContent,
    '결정대기': decisions
  };

  const sh = ss.getSheetByName('Daily');
  if (!sh) throw new Error('daily_sheet_missing');
  const width = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, width).getDisplayValues()[0].map(function (v) { return String(v).trim(); });
  if (!headers.length || headers[0] !== '날짜') throw new Error('daily_headers_missing');

  const lastRow = sh.getLastRow();
  let targetRow = -1;
  if (lastRow >= 2) {
    const colA = sh.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    for (let i = 0; i < colA.length; i += 1) {
      if (kstDate_(colA[i][0]) === today) { targetRow = i + 2; break; }
    }
  }
  if (targetRow < 0) {
    targetRow = lastRow + 1;
    sh.getRange(targetRow, 1).setValue(today);
  }
  Object.keys(values).forEach(function (key) {
    const idx = headers.indexOf(key);
    if (idx >= 0) sh.getRange(targetRow, idx + 1).setValue(values[key]);
  });
  const idx = headers.indexOf('날짜');
  if (idx >= 0) sh.getRange(targetRow, idx + 1).setValue(today);
  log_('macroDailySnapshot', 'success', today + ' row ' + targetRow);
  return { ok: true, macro: 'dailySnapshot', date: today, row: targetRow, values: values };
}

function macroAppendNote_(payload) {
  const text = String(payload.text || '').trim();
  if (!text) throw new Error('invalid_note');
  if (text.length > 500) throw new Error('invalid_note');
  const ss = book_();
  let sh = ss.getSheetByName('Notes');
  if (!sh) {
    sh = ss.insertSheet('Notes');
    sh.appendRow(['날짜', '출처', '메모']);
  }
  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  sh.appendRow([stamp, '매크로', text]);
  return { ok: true, macro: 'appendNote', at: stamp };
}
