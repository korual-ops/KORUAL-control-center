/* KORUAL 매크로 모듈 — 설치 없이 Google Sheets 안에서 도는 VBA 스타일 매크로.
 * 모든 쓰기는 이 프로젝트가 이미 쓰는 운영시트 v2의 허용된 탭에만 한다.
 */
const KORUAL_MACRO_VERSION = 'v1';

const KORUAL_MACROS = {
  dailySnapshot: {
    label: '오늘 Daily 스냅샷 갱신',
    description: '오늘의 주문·매출·공헌이익·품절·견적·콘텐츠·결정 대기를 Daily 탭에 기록(있으면 그 행을 갱신)',
    write: true,
    category: '일일 운영'
  },
  appendNote: {
    label: '메모 추가',
    description: 'Notes 탭에 날짜·출처·메모 한 줄 추가',
    write: true,
    category: '기록'
  },
  formulaAudit: {
    label: '수식 오류 점검',
    description: '운영시트 전 탭에서 #REF!·#VALUE!·#N/A 같은 수식 오류를 찾아 보고',
    write: false,
    category: '점검'
  },
  lowStockReport: {
    label: '재고 부족 점검',
    description: 'Inventory에서 품절·안전재고 이하 SKU와 발주제안 수량을 추출',
    write: false,
    category: '재고'
  },
  overdueQuotes: {
    label: '기한 지난 견적 점검',
    description: '회신기한이 지났는데 미회신인 견적을 Quotes에서 추출',
    write: false,
    category: '견적'
  },
  essentialCheck: {
    label: '필수 점검 한 번에',
    description: '수식 오류·재고 부족·기한 지난 견적을 한 번에 점검',
    write: false,
    category: '점검'
  },
  pendingShipments: {
    label: '배송 대기 주문 점검',
    description: 'Orders에서 배송완료·취소가 아닌데 송장번호가 없는 주문 추출',
    write: false,
    category: '주문·배송'
  },
  weeklyTrend: {
    label: '최근 7일 추이',
    description: 'Daily 탭의 최근 7개 행에서 주문·매출 합계와 평균 계산',
    write: false,
    category: '분석'
  },
  recentContent: {
    label: '최근 7일 콘텐츠 수',
    description: 'Content 탭에서 최근 7일 게시 건수와 최신 5건 추출',
    write: false,
    category: '콘텐츠'
  },
  todayBriefText: {
    label: '오늘 브리핑 문장 만들기',
    description: '오늘 매출·재고·견적·점검 결과를 텔레그램용 짧은 문장으로 생성',
    write: false,
    category: '일일 운영'
  },
  writeDailyLog: {
    label: '오늘 운영 일지 기록',
    description: 'Daily 스냅샷을 갱신하고 오늘 브리핑 요약을 Notes에 한 줄 기록',
    write: true,
    category: '일일 운영'
  }
};

function listMacros_() {
  const macros = Object.keys(KORUAL_MACROS).map(function (name) {
    return {
      name: name,
      label: KORUAL_MACROS[name].label,
      description: KORUAL_MACROS[name].description,
      write: KORUAL_MACROS[name].write,
      category: KORUAL_MACROS[name].category || '기타'
    };
  });
  return { ok: true, version: KORUAL_MACRO_VERSION, macros: macros };
}

function runMacro_(payload) {
  const name = String((payload && payload.name) || '').trim();
  if (!name || !KORUAL_MACROS[name]) throw new Error('unknown_macro');
  if (name === 'dailySnapshot') return macroDailySnapshot_();
  if (name === 'appendNote') return macroAppendNote_(payload || {});
  if (name === 'formulaAudit') return macroFormulaAudit_();
  if (name === 'lowStockReport') return macroLowStockReport_();
  if (name === 'overdueQuotes') return macroOverdueQuotes_();
  if (name === 'essentialCheck') return macroEssentialCheck_();
  if (name === 'pendingShipments') return macroPendingShipments_();
  if (name === 'weeklyTrend') return macroWeeklyTrend_();
  if (name === 'recentContent') return macroRecentContent_();
  if (name === 'todayBriefText') return macroTodayBriefText_();
  if (name === 'writeDailyLog') return macroWriteDailyLog_();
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

function macroFormulaAudit_() {
  const ss = book_();
  const tabs = ['Dashboard', 'Orders', 'Quotes', 'Inventory', 'Margin', 'Daily', 'Decisions', 'Automations', 'Content', 'Channels', 'Formulas', 'Telegram', 'Notes'];
  const pattern = /^#(REF!|VALUE!|N\/A|DIV\/0!|NAME\?|ERROR!|NUM!|NULL!)$/;
  const samples = [];
  let errorCount = 0;
  let tabsChecked = 0;
  tabs.forEach(function (tab) {
    const sh = ss.getSheetByName(tab);
    if (!sh) return;
    const lastRow = sh.getLastRow();
    const lastCol = sh.getLastColumn();
    if (lastRow < 1 || lastCol < 1) return;
    tabsChecked += 1;
    const values = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    for (let r = 0; r < values.length; r += 1) {
      for (let c = 0; c < values[r].length; c += 1) {
        const v = String(values[r][c] || '').trim();
        if (pattern.test(v)) {
          errorCount += 1;
          if (samples.length < 10) samples.push({ tab: tab, cell: 'R' + (r + 1) + 'C' + (c + 1), value: v });
        }
      }
    }
  });
  log_('macroFormulaAudit', 'success', 'errors=' + errorCount + ' tabs=' + tabsChecked);
  return { ok: true, macro: 'formulaAudit', tabsChecked: tabsChecked, errorCount: errorCount, samples: samples };
}

function macroLowStockReport_() {
  const inv = readTab_('Inventory');
  const soldOut = [];
  const lowStock = [];
  inv.rows.forEach(function (row) {
    const sku = String(pick_(inv.headers, row, 'SKU') || '').trim();
    if (!sku) return;
    const stock = Number(pick_(inv.headers, row, '재고')) || 0;
    const safety = Number(pick_(inv.headers, row, '안전재고')) || 0;
    const status = String(pick_(inv.headers, row, '상태') || '');
    const name = String(pick_(inv.headers, row, '상품명') || '');
    const reorder = Number(pick_(inv.headers, row, '발주제안')) || 0;
    if (/품절/.test(status) || stock <= 0) {
      soldOut.push({ sku: sku, name: name, stock: stock, reorder: reorder });
    } else if (stock <= safety) {
      lowStock.push({ sku: sku, name: name, stock: stock, safety: safety, reorder: reorder });
    }
  });
  log_('macroLowStockReport', 'success', 'soldout=' + soldOut.length + ' low=' + lowStock.length);
  return { ok: true, macro: 'lowStockReport', soldOut: soldOut, lowStock: lowStock };
}

function macroOverdueQuotes_() {
  const q = readTab_('Quotes');
  const today = kstDate_(new Date());
  const overdue = [];
  q.rows.forEach(function (row) {
    const code = String(pick_(q.headers, row, '견적코드') || '').trim();
    if (!code) return;
    const status = String(pick_(q.headers, row, '상태') || '');
    if (/회신|완료|취소|거절|closed|done/i.test(status)) return;
    const due = kstDate_(pick_(q.headers, row, '회신기한'));
    if (due && due < today) {
      overdue.push({
        code: code,
        company: String(pick_(q.headers, row, '호텔/업체') || ''),
        due: due,
        status: status
      });
    }
  });
  log_('macroOverdueQuotes', 'success', 'overdue=' + overdue.length);
  return { ok: true, macro: 'overdueQuotes', today: today, overdue: overdue };
}

function macroEssentialCheck_() {
  const audit = macroFormulaAudit_();
  const stock = macroLowStockReport_();
  const quotes = macroOverdueQuotes_();
  log_('macroEssentialCheck', 'success', 'errors=' + audit.errorCount + ' soldout=' + stock.soldOut.length + ' overdue=' + quotes.overdue.length);
  return {
    ok: true,
    macro: 'essentialCheck',
    formulaErrors: audit.errorCount,
    soldOut: stock.soldOut.length,
    lowStock: stock.lowStock.length,
    overdueQuotes: quotes.overdue.length,
    details: {
      formula: audit.samples,
      stock: stock.soldOut.slice(0, 5),
      quotes: quotes.overdue.slice(0, 5)
    }
  };
}

function num_(v) {
  const n = Number(String(v === null || v === undefined ? '' : v).replace(/[^0-9.\-]/g, ''));
  return isFinite(n) ? n : 0;
}

function macroPendingShipments_() {
  const o = readTab_('Orders');
  const list = [];
  o.rows.forEach(function (row) {
    const id = String(pick_(o.headers, row, '주문번호') || '').trim();
    if (!id) return;
    const status = String(pick_(o.headers, row, '배송상태') || '').trim();
    if (/배송완료|취소|환불/.test(status)) return;
    const tracking = String(pick_(o.headers, row, '송장번호') || '').trim();
    if (tracking && /배송중|출고/.test(status)) return;
    list.push({
      orderId: id,
      date: kstDate_(pick_(o.headers, row, '주문일')),
      channel: String(pick_(o.headers, row, '채널') || ''),
      status: status,
      tracking: tracking
    });
  });
  log_('macroPendingShipments', 'success', 'pending=' + list.length);
  return { ok: true, macro: 'pendingShipments', count: list.length, pending: list.slice(0, 20) };
}

function macroWeeklyTrend_() {
  const d = readTab_('Daily');
  const rows = d.rows.filter(function (row) { return kstDate_(pick_(d.headers, row, '날짜')); });
  rows.sort(function (a, b) {
    return kstDate_(pick_(d.headers, a, '날짜')).localeCompare(kstDate_(pick_(d.headers, b, '날짜')));
  });
  const recent = rows.slice(-7);
  let orders = 0;
  let sales = 0;
  let margin = 0;
  recent.forEach(function (row) {
    orders += num_(pick_(d.headers, row, '주문건수'));
    sales += num_(pick_(d.headers, row, '매출'));
    margin += num_(pick_(d.headers, row, '공헌이익'));
  });
  return {
    ok: true,
    macro: 'weeklyTrend',
    days: recent.length,
    from: recent.length ? kstDate_(pick_(d.headers, recent[0], '날짜')) : '',
    to: recent.length ? kstDate_(pick_(d.headers, recent[recent.length - 1], '날짜')) : '',
    orders: orders,
    sales: sales,
    margin: margin
  };
}

function macroRecentContent_() {
  const c = readTab_('Content');
  const today = kstDate_(new Date());
  const from = kstDate_(new Date(Date.now() - 6 * 86400000));
  const rows = c.rows.filter(function (row) {
    const day = kstDate_(pick_(c.headers, row, '날짜'));
    return day && day >= from && day <= today;
  });
  const latest = rows.slice(-5).reverse().map(function (row) {
    return {
      date: kstDate_(pick_(c.headers, row, '날짜')),
      channel: String(pick_(c.headers, row, '채널') || ''),
      text: String(pick_(c.headers, row, '내용') || pick_(c.headers, row, '메모') || '').slice(0, 80)
    };
  });
  return { ok: true, macro: 'recentContent', from: from, to: today, count: rows.length, latest: latest };
}

function macroTodayBriefText_() {
  const report = summary_();
  const stock = macroLowStockReport_();
  const quotes = macroOverdueQuotes_();
  const audit = macroFormulaAudit_();
  const lines = [
    '코루알 오늘 현황 · ' + kstDate_(new Date()), 
    '매출 오늘 ' + report.today.orders + '건 · ' + report.today.sales + '원 / 이번 달 ' + report.month.sales + '원',
    '재고 품절 ' + stock.soldOut.length + ' SKU · 부족 ' + stock.lowStock.length + ' SKU',
    '견적 기한 지남 ' + quotes.overdue.length + '건',
    '수식 오류 ' + audit.errorCount + '건'
  ];
  return { ok: true, macro: 'todayBriefText', text: lines.join('\n') };
}

function macroWriteDailyLog_() {
  const snap = macroDailySnapshot_();
  const brief = macroTodayBriefText_();
  const ss = book_();
  let sh = ss.getSheetByName('Notes');
  if (!sh) {
    sh = ss.insertSheet('Notes');
    sh.appendRow(['날짜', '출처', '메모']);
  }
  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  sh.appendRow([stamp, '매크로', brief.text.replace(/\n/g, ' / ')]);
  return { ok: true, macro: 'writeDailyLog', date: snap.date, row: snap.row, brief: brief.text };
}
