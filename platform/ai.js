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

  function addRow(role, content, failed) {
    var box = document.getElementById('aiMessages');
    var row = el('div', 'ai-msg-row ' + role);
    if (role === 'ai') row.appendChild(el('div', 'ai-avatar', 'K'));
    var bubble = el('div', 'ai-bubble');
    bubble.appendChild(document.createTextNode(content));
    var t = el('time', '', timeLabel());
    bubble.appendChild(t);
    if (failed) {
      var retry = el('button', 'ai-retry', '다시 시도');
      retry.type = 'button';
      retry.addEventListener('click', function () { retryLast(); });
      bubble.appendChild(retry);
    }
    row.appendChild(bubble);
    box.appendChild(row);
    scroll();
    return { row: row, bubble: bubble };
  }

  function render() {
    var box = document.getElementById('aiMessages');
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!messages.length) {
      addRow('ai', '안녕하세요, KORUAL AI입니다. 호텔 타월 구성·가격, B2B 단가, 재입고 알림을 안내해 드릴게요.');
      return;
    }
    messages.forEach(function (m) { addRow(m.role === 'user' ? 'user' : 'ai', m.content); });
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
          if (text) { messages.push({ role: 'assistant', content: text }); messages = messages.slice(-MAX_STORED); save(); render(); }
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
          messages.push({ role: 'assistant', content: String(data.reply) });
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
