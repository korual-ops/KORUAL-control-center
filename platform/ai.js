/* KORUAL AI 전용 채팅 페이지 — /ai */
(function () {
  'use strict';
  var ENDPOINT = '/api/ai';
  var STORAGE_KEY = 'korual_ai_messages_v1';
  var SESSIONS_KEY = 'korual_ai_sessions_v1';
  var MAX_STORED = 20;
  var MAX_SENT = 8;
  var messages = load();
  var sessionId = 's' + Date.now();
  var busy = false;
  var lastFailed = null;

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'; }).slice(-MAX_STORED) : [];
    } catch (e) { return []; }
  }
  function save() {
    var trimmed = messages.slice(-MAX_STORED);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed)); } catch (e) {}
    try {
      var list = JSON.parse(localStorage.getItem(SESSIONS_KEY) || '[]');
      if (!Array.isArray(list)) list = [];
      var first = trimmed.filter(function (m) { return m.role === 'user'; })[0];
      var item = { id: sessionId, title: first ? first.content.slice(0, 28) : '새 대화', messages: trimmed, updated: Date.now() };
      list = [item].concat(list.filter(function (s) { return s.id !== sessionId; })).slice(0, 12);
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(list));
    } catch (e) {}
    renderSessions();
  }
  function renderSessions() {
    var box = document.getElementById('aiSessionList');
    if (!box) return;
    var list = [];
    try { list = JSON.parse(localStorage.getItem(SESSIONS_KEY) || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) list = [];
    while (box.firstChild) box.removeChild(box.firstChild);
    list.forEach(function (s) {
      var b = el('button', 'ai-session' + (s.id === sessionId ? ' active' : ''), s.title || '대화');
      b.type = 'button';
      b.addEventListener('click', function () {
        if (busy) return;
        sessionId = s.id; messages = Array.isArray(s.messages) ? s.messages.slice(-MAX_STORED) : []; save(); render();
      });
      box.appendChild(b);
    });
  }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function scroll() { var box = document.getElementById('aiMessages'); box.scrollTop = box.scrollHeight; }
  function timeLabel() { return new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }); }

  var FEEDBACK_KEY = 'korual_ai_feedback_v1';
  function addRow(role, content, failed, meta) {
    var box = document.getElementById('aiMessages');
    var row = el('div', 'ai-msg-row ' + role);
    if (role === 'ai') row.appendChild(el('div', 'ai-avatar', 'K'));
    var bubble = el('div', 'ai-bubble');
    bubble.appendChild(document.createTextNode(content));
    var t = el('time', '', timeLabel() + (meta ? ' · ' + meta : ''));
    bubble.appendChild(t);
    if (failed) {
      var retry = el('button', 'ai-retry', '다시 시도');
      retry.type = 'button';
      retry.addEventListener('click', function () { retryLast(); });
      bubble.appendChild(retry);
    }
    if (role === 'ai' && content && !failed) {
      var tools = el('div', 'ai-tools');
      var copy = el('button', 'ai-tool', '복사');
      copy.type = 'button';
      copy.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(content).then(function () { copy.textContent = '복사됨'; setTimeout(function () { copy.textContent = '복사'; }, 1200); });
      });
      tools.appendChild(copy);
      function vote(v) {
        var list = []; try { list = JSON.parse(localStorage.getItem(FEEDBACK_KEY) || '[]'); } catch (e) {}
        if (!Array.isArray(list)) list = [];
        list.push({ at: Date.now(), vote: v, text: content.slice(0, 200), reason: null });
        list = list.slice(-100);
        try { localStorage.setItem(FEEDBACK_KEY, JSON.stringify(list)); } catch (e) {}
        Array.prototype.forEach.call(tools.querySelectorAll('.ai-tool[data-vote]'), function (b) { b.classList.remove('on'); });
        if (v === 'down') {
          var reasons = el('span', 'ai-reasons');
          ['가격 틀림', '답이 아님', '너무 길어요'].forEach(function (r) {
            var rb = el('button', 'ai-tool', r); rb.type = 'button';
            rb.addEventListener('click', function () {
              var again = []; try { again = JSON.parse(localStorage.getItem(FEEDBACK_KEY) || '[]'); } catch (e) {}
              if (Array.isArray(again) && again.length) { again[again.length - 1].reason = r; try { localStorage.setItem(FEEDBACK_KEY, JSON.stringify(again)); } catch (e) {} }
              Array.prototype.forEach.call(reasons.querySelectorAll('button'), function (x) { x.classList.remove('on'); }); rb.classList.add('on');
            });
            reasons.appendChild(rb);
          });
          var old = tools.querySelector('.ai-reasons'); if (old) old.remove();
          tools.appendChild(reasons);
        }
      }
      var up = el('button', 'ai-tool', '👍'); up.type = 'button'; up.setAttribute('data-vote', 'up');
      up.addEventListener('click', function () { up.classList.add('on'); vote('up'); });
      var down = el('button', 'ai-tool', '👎'); down.type = 'button'; down.setAttribute('data-vote', 'down');
      down.addEventListener('click', function () { down.classList.add('on'); vote('down'); });
      tools.appendChild(up); tools.appendChild(down);
      bubble.appendChild(tools);
    }
    row.appendChild(bubble);
    box.appendChild(row);
    scroll();
    return { row: row, bubble: bubble };
  }

  /* AI 견적 도우미: 대화에서 B2B 견적 의도와 수량을 읽으면 상품 페이지의
   * 기존 B2B 견적 폼으로 가는 링크를 대화 아래에 보여 준다. 접수는 기존
   * 견적 폼(/api/b2b-quote)이 그대로 맡는다 — 여기서 보내거나 저장하는 것은 없다.
   * 링크는 같은 탭에서 열리는 평범한 상대 경로(href)다.
   *
   * 2단계: 링크 문구에 수량별 예상 단가를 보여 준다. 금액은 공개 카탈로그
   * GET /api/catalog의 b2b.tiers에서만 읽고(하드코딩 없음), 페이지 메모리에 한 번만
   * 불러 캐시한다. 실패하면 조용히 1단계 문구를 그대로 둔다.
   *
   * 정직한 수량 규칙: 단가표에 정확히 있는 수량만 선택·금액 표시. 단가표 밖 수량
   * (75장, 1000장 …)은 가장 가까운 수량으로 바꾸지 않고 금액도 보여 주지 않으며
   * "별도 견적"이라고 적고 요청 수량을 메모에 적어 보낸다. 10장 미만은 수량 없이
   * 견적 폼만 연다. */
  var QUOTE_CATALOG_URL = '/api/catalog';
  var quoteTiers = null;        // null=아직 모름, 배열=불러온 공개 단가표
  var quoteTiersLoading = false;
  var quoteTiersFailed = false;

  function loadQuoteTiers() {
    if (quoteTiers !== null || quoteTiersLoading || quoteTiersFailed) return;
    quoteTiersLoading = true;
    fetch(QUOTE_CATALOG_URL, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (data) {
        quoteTiersLoading = false;
        var helper = globalThis.KorualQuoteHelper;
        var tiers = helper && helper.extractQuoteTiers ? helper.extractQuoteTiers(data) : null;
        if (tiers) { quoteTiers = tiers; renderQuoteCta(); }
        else quoteTiersFailed = true;
      })
      .catch(function () { quoteTiersLoading = false; quoteTiersFailed = true; });
  }

  function renderQuoteCta() {
    var box = document.getElementById('aiQuoteCta');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var helper = globalThis.KorualQuoteHelper;
    var texts = [];
    messages.forEach(function (m) { if (m.role === 'user') texts.push(m.content); });
    var offer = helper ? helper.detectQuoteOpportunity(texts) : null;
    if (!offer) { box.hidden = true; return; }
    box.hidden = false;
    if (offer.quantity && quoteTiers === null && !quoteTiersFailed) loadQuoteTiers();
    var label = helper && helper.formatQuoteCtaLabel
      ? helper.formatQuoteCtaLabel(offer, quoteTiers)
      : ('B2B 견적 폼 열기' + (offer.quantity ? ' — ' + offer.quantity + '장 선택됨' : ''));
    var link = el('a', 'ai-quote-link', label);
    link.href = offer.url;
    box.appendChild(link);
    var tiers = helper && helper.QUOTE_QUANTITIES ? helper.QUOTE_QUANTITIES : [];
    var minTier = tiers.length ? Math.min.apply(null, tiers) : null;
    var tierRange = tiers.length ? tiers.join('·') + '장' : '';
    var requested = typeof offer.requested === 'number' ? offer.requested : null;
    var offTier = !offer.quantity && requested !== null && minTier !== null && requested >= minTier;
    var memoText = offTier && helper && helper.requestMemo ? helper.requestMemo(requested, offer.memo_hint) : null;
    var note = '내용을 확인하고 직접 제출해 주세요.';
    if (offer.quantity_raw && !offer.quantity) {
      if (offTier) {
        note = '대화의 ' + offer.quantity_raw + ' 요청은 단가표(' + tierRange + ') 밖이라 수량을 선택하지 않고, 요청 수량을 메모에 적어 견적 폼을 엽니다. 금액은 표시하지 않습니다. ' + note;
      } else {
        note = '대화의 ' + offer.quantity_raw + ' 요청은 단가표(' + minTier + '장부터) 밖이라 수량 선택 없이 견적 폼만 엽니다. ' + note;
      }
    } else if (offer.quantity_raw && offer.quantity_raw !== offer.quantity + '장') {
      note = '대화의 ' + offer.quantity_raw + ' 요청은 단가표의 ' + offer.quantity + '장 옵션으로 선택됩니다. ' + note;
    }
    var filled = [];
    if (offer.quantity) filled.push(offer.quantity + '장');
    if (memoText) filled.push("메모 '" + memoText + "'");
    else if (offer.memo_hint) filled.push("메모 '" + offer.memo_hint + "'");
    note = filled.length
      ? '상품 페이지의 B2B 견적 요청 폼에 ' + filled.join(', ') + ' 미리 채워집니다. ' + note
      : '상품 페이지의 B2B 견적 요청 폼으로 이동합니다. ' + note;
    box.appendChild(el('span', 'ai-quote-note', note));
  }

  function render() {
    var box = document.getElementById('aiMessages');
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!messages.length) {
      addRow('ai', '안녕하세요, KORUAL AI입니다. 호텔 타월 구성·가격, B2B 단가, 재입고 알림을 안내해 드릴게요.');
    } else {
      messages.forEach(function (m) { addRow(m.role === 'user' ? 'user' : 'ai', m.content, false, m.meta); });
    }
    renderQuoteCta();
  }

  function setBusy(v) {
    busy = v;
    document.getElementById('aiSend').disabled = v;
    var input = document.getElementById('aiInput');
    input.disabled = v;
    var status = document.getElementById('aiStatus');
    status.textContent = v ? '답변을 준비하고 있어요…' : '온라인 · Gemini/OpenAI/Claude';
  }

  function typingRow() {
    var box = document.getElementById('aiMessages');
    var row = el('div', 'ai-msg-row ai');
    row.appendChild(el('div', 'ai-avatar', 'K'));
    var bubble = el('div', 'ai-bubble');
    var dots = el('span', 'ai-typing');
    dots.appendChild(el('i')); dots.appendChild(el('i')); dots.appendChild(el('i'));
    bubble.appendChild(dots);
    row.appendChild(bubble);
    box.appendChild(row);
    scroll();
    return row;
  }

  function send(text) {
    var q = String(text || '').trim();
    if (!q || busy) return;
    lastFailed = null;
    messages.push({ role: 'user', content: q });
    messages = messages.slice(-MAX_STORED);
    save(); render();
    askServer();
  }

  function retryLast() {
    if (busy) return;
    if (!lastFailed) return;
    // Remove the failed error bubble visually by re-rendering stored messages.
    render();
    askServer();
  }

  function askServer() {
    setBusy(true);
    var pending = typingRow();
    var payload = messages.slice(-MAX_SENT);
    var started = Date.now();
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify({ messages: payload, stream: true }),
      signal: controller ? controller.signal : undefined,
    }).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (r.ok && ct.indexOf('text/event-stream') !== -1 && r.body && r.body.getReader) {
        if (pending.parentNode) pending.parentNode.removeChild(pending);
        var row = addRow('ai', '', false);
        var bubble = row.bubble;
        var text = '';
        var meta = '';
        var started = Date.now();
        var dec = new TextDecoder();
        var reader = r.body.getReader();
        var buf = '';
        function pump() {
          return reader.read().then(function (chunk) {
            if (chunk.done) return finish();
            buf += dec.decode(chunk.value, { stream: true });
            var parts = buf.split('\n\n'); buf = parts.pop();
            parts.forEach(function (ev) {
              var line = ev.split('\n').filter(function (l) { return l.indexOf('data:') === 0; })[0];
              if (!line) return;
              try {
                var obj = JSON.parse(line.slice(5).trim());
                if (obj.provider) meta = obj.provider + (obj.cached ? ' · 캐시' : '');
                if (obj.delta) {
                  text += obj.delta;
                  while (bubble.firstChild) bubble.removeChild(bubble.firstChild);
                  bubble.appendChild(document.createTextNode(text));
                  var t = el('time', '', timeLabel()); bubble.appendChild(t); scroll();
                }
              } catch (e) {}
            });
            return pump();
          });
        }
        function finish() {
          if (timer) clearTimeout(timer);
          setBusy(false);
          if (text) { var sec = ((Date.now() - started) / 1000).toFixed(1) + '초'; messages.push({ role: 'assistant', content: text, meta: (meta || 'AI') + ' · ' + sec }); messages = messages.slice(-MAX_STORED); save(); render(); }
          else { if (row.row.parentNode) row.row.parentNode.removeChild(row.row); lastFailed = true; addRow('ai', '답변이 비어 있어요. 다시 시도해 주세요.', true); }
        }
        return pump().catch(function () {
          if (timer) clearTimeout(timer); setBusy(false); lastFailed = true;
          if (row.row.parentNode) row.row.parentNode.removeChild(row.row);
          addRow('ai', '스트림이 끊겼어요. 다시 시도해 주세요.', true);
        });
      }
      return r.json().catch(function () { return { ok: false, error: 'INVALID_RESPONSE' }; }).then(function (data) {
        if (timer) clearTimeout(timer);
        if (pending.parentNode) pending.parentNode.removeChild(pending);
        setBusy(false);
        if (r.status === 200 && data && data.ok && data.reply) {
          messages.push({ role: 'assistant', content: String(data.reply), meta: (data.provider || 'AI') + (data.cached ? ' · 캐시' : '') + ' · ' + ((Date.now() - started) / 1000).toFixed(1) + '초' });
          messages = messages.slice(-MAX_STORED); save(); render();
          return;
        }
        lastFailed = true;
        addRow('ai', '지금은 답변을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.', true);
      });
    }).catch(function () {
      if (timer) clearTimeout(timer);
      if (pending.parentNode) pending.parentNode.removeChild(pending);
      setBusy(false);
      lastFailed = true;
      addRow('ai', '네트워크 오류로 답변을 받지 못했어요. 연결을 확인하고 다시 시도해 주세요.', true);
    });
  }

  function syncInput() {
    var input = document.getElementById('aiInput');
    input.style.height = 'auto';
    input.style.height = Math.min(120, input.scrollHeight) + 'px';
    document.getElementById('aiCount').textContent = input.value.length + ' / 800';
  }

  document.addEventListener('DOMContentLoaded', function () {
    render(); renderSessions();
    var newBtn = document.getElementById('aiNewChat');
    if (newBtn) newBtn.addEventListener('click', function () { if (busy) return; sessionId = 's' + Date.now(); messages = []; save(); render(); document.getElementById('aiInput').focus(); });
    var form = document.getElementById('aiForm');
    var input = document.getElementById('aiInput');
    form.addEventListener('submit', function (e) { e.preventDefault(); var v = input.value; if (!v.trim() || busy) return; input.value = ''; syncInput(); send(v); });
    input.addEventListener('input', syncInput);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
    Array.prototype.forEach.call(document.querySelectorAll('#aiSuggest button'), function (b) {
      b.addEventListener('click', function () { send(b.getAttribute('data-q')); });
    });
    var cats = document.querySelectorAll('#aiCats button');
    function filterCat(cat) {
      Array.prototype.forEach.call(cats, function (c) {
        var on = c.getAttribute('data-cat') === cat;
        c.classList.toggle('active', on); c.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      Array.prototype.forEach.call(document.querySelectorAll('#aiSuggest button'), function (b) {
        b.classList.toggle('hidden', cat !== 'all' && b.getAttribute('data-cat') !== cat);
      });
    }
    Array.prototype.forEach.call(cats, function (c) {
      c.addEventListener('click', function () { filterCat(c.getAttribute('data-cat')); });
    });
    document.getElementById('aiClear').addEventListener('click', function () {
      if (busy) return;
      messages = []; lastFailed = null; save(); render(); input.focus();
    });
  });
})();
