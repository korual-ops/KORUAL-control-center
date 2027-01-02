/* KORUAL AI — 상품·B2B 상담 위젯.
 * 피클처럼 대화를 이어 가는 AI 비서를 상품 페이지와 홈에 띄운다.
 * 대화는 이 브라우저(localStorage)에만 저장하고, 서버에는 최근 대화만 보낸다.
 */
(function (global) {
  'use strict';
  var ENDPOINT = '/api/ai';
  var STORAGE_KEY = 'korual_ai_messages_v1';
  var MAX_STORED = 20;
  var MAX_SENT = 8;

  function loadMessages() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'; }).slice(-MAX_STORED) : [];
    } catch (e) { return []; }
  }
  function saveMessages(list) {
    try { if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(-MAX_STORED))); } catch (e) {}
  }

  function mount(doc) {
    if (!doc || doc.getElementById('korualAiRoot')) return;
    var root = doc.createElement('div');
    root.id = 'korualAiRoot';
    root.innerHTML = '<style>' +
      '#korualAiRoot{position:fixed;right:18px;bottom:18px;z-index:9999;font-family:inherit}' +
      '#korualAiOpen{background:#16151A;color:#E8D7B0;border:1px solid #A78A5B;border-radius:999px;padding:12px 18px;font-weight:700;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.25)}' +
      '#korualAiPanel{position:fixed;right:18px;bottom:74px;width:min(360px,calc(100vw - 36px));height:min(520px,calc(100vh - 110px));background:#FBFAF6;color:#16151A;border:1px solid #A78A5B;border-radius:14px;display:none;flex-direction:column;box-shadow:0 18px 48px rgba(0,0,0,.35);overflow:hidden}' +
      '#korualAiPanel.open{display:flex}' +
      '.kua-head{padding:12px 14px;background:#16151A;color:#E8D7B0;display:flex;justify-content:space-between;align-items:center;font-size:14px}' +
      '.kua-head small{color:#B9AD97;font-weight:400;display:block;font-size:11px;margin-top:2px}' +
      '.kua-close{background:none;border:0;color:#E8D7B0;font-size:18px;cursor:pointer}' +
      '.kua-body{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.55}' +
      '.kua-msg{max-width:88%;padding:9px 11px;border-radius:12px;white-space:pre-wrap;word-break:keep-all;overflow-wrap:anywhere}' +
      '.kua-user{align-self:flex-end;background:#16151A;color:#fff;border-bottom-right-radius:3px}' +
      '.kua-ai{align-self:flex-start;background:#EFEADF;border-bottom-left-radius:3px}' +
      '.kua-chips{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 8px}' +
      '.kua-chip{font-size:11px;border:1px solid #CFC6B5;background:#fff;border-radius:999px;padding:5px 9px;cursor:pointer}' +
      '.kua-form{display:flex;gap:6px;padding:10px;border-top:1px solid #E3DDD0;background:#fff}' +
      '.kua-input{flex:1;border:1px solid #CFC6B5;border-radius:8px;padding:9px;font-size:13px;resize:none;max-height:80px}' +
      '.kua-send{background:#16151A;color:#E8D7B0;border:0;border-radius:8px;padding:0 12px;cursor:pointer;font-weight:700}' +
      '.kua-send:disabled{opacity:.5;cursor:wait}' +
      '.kua-note{font-size:10px;color:#7A7468;padding:0 12px 8px;background:#fff}' +
      '</style>' +
      '<button id="korualAiOpen" type="button" aria-label="KORUAL AI 상담 열기">KORUAL AI</button>' +
      '<section id="korualAiPanel" role="dialog" aria-modal="false" aria-label="KORUAL AI 상담">' +
      '<div class="kua-head"><div><strong>KORUAL AI</strong><small>호텔 타월·B2B 견적 상담</small></div><a href="/ai" style="color:#E8D7B0;font-size:11px;margin-left:8px;text-decoration:underline">전체 화면</a><button id="korualAiClose" class="kua-close" type="button" aria-label="닫기">×</button></div>' +
      '<div id="korualAiBody" class="kua-body" aria-live="polite"></div>' +
      '<div class="kua-chips"><button type="button" class="kua-chip" data-q="호텔 타월 가격과 구성 알려줘">가격·구성</button><button type="button" class="kua-chip" data-q="B2B 100장 단가는 얼마야?">B2B 단가</button><button type="button" class="kua-chip" data-q="재입고 알림은 어떻게 신청해?">재입고 알림</button></div>' +
      '<form id="korualAiForm" class="kua-form"><textarea id="korualAiInput" class="kua-input" rows="1" maxlength="800" placeholder="궁금한 점을 물어보세요"></textarea><button id="korualAiSend" class="kua-send" type="submit">전송</button></form>' +
      '<div class="kua-note">AI 답변은 참고용이며, 결제·발주·환불은 담당자 확인 후 진행됩니다.</div>' +
      '</section>';
    doc.body.appendChild(root);

    var panel = doc.getElementById('korualAiPanel');
    var body = doc.getElementById('korualAiBody');
    var form = doc.getElementById('korualAiForm');
    var input = doc.getElementById('korualAiInput');
    var send = doc.getElementById('korualAiSend');
    var messages = loadMessages();

    function render() {
      while (body.firstChild) body.removeChild(body.firstChild);
      if (!messages.length) {
        var hello = doc.createElement('div');
        hello.className = 'kua-msg kua-ai';
        hello.textContent = '안녕하세요, KORUAL AI입니다. 호텔 타월 구성·가격, B2B 단가, 재입고 알림을 안내해 드릴게요.';
        body.appendChild(hello);
      }
      messages.forEach(function (m) {
        var div = doc.createElement('div');
        div.className = 'kua-msg ' + (m.role === 'user' ? 'kua-user' : 'kua-ai');
        div.textContent = m.content;
        body.appendChild(div);
      });
      body.scrollTop = body.scrollHeight;
    }
    function open() { panel.classList.add('open'); render(); input.focus(); }
    doc.getElementById('korualAiOpen').addEventListener('click', open);
    doc.getElementById('korualAiClose').addEventListener('click', function () { panel.classList.remove('open'); });
    Array.prototype.forEach.call(root.querySelectorAll('.kua-chip'), function (chip) {
      chip.addEventListener('click', function () { input.value = chip.getAttribute('data-q') || ''; open(); input.focus(); });
    });

    function push(role, content) {
      messages.push({ role: role, content: content });
      messages = messages.slice(-MAX_STORED);
      saveMessages(messages);
      render();
    }

    function ask(text) {
      var q = String(text || '').trim();
      if (!q) return;
      push('user', q);
      input.value = '';
      send.disabled = true;
      var pending = doc.createElement('div');
      pending.className = 'kua-msg kua-ai';
      pending.textContent = '생각 중…';
      body.appendChild(pending);
      body.scrollTop = body.scrollHeight;
      var payload = messages.slice(-MAX_SENT);
      fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ messages: payload }),
      }).then(function (r) {
        return r.json().catch(function () { return { ok: false, error: 'INVALID_RESPONSE' }; }).then(function (data) { return { status: r.status, data: data }; });
      }).then(function (res) {
        send.disabled = false;
        if (res.status === 200 && res.data && res.data.ok && res.data.reply) {
          push('assistant', String(res.data.reply));
        } else {
          if (pending.parentNode) pending.parentNode.removeChild(pending);
          var err = doc.createElement('div');
          err.className = 'kua-msg kua-ai';
          err.textContent = '지금은 AI 답변을 불러오지 못했어요. 상품 페이지의 안내를 확인하시거나 잠시 뒤 다시 시도해 주세요.';
          body.appendChild(err);
        }
      }).catch(function () {
        send.disabled = false;
        if (pending.parentNode) pending.parentNode.removeChild(pending);
        var err = doc.createElement('div');
        err.className = 'kua-msg kua-ai';
        err.textContent = '네트워크 오류로 답변을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.';
        body.appendChild(err);
      });
    }

    form.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
    render();
  }

  global.KorualAI = Object.freeze({ ENDPOINT: ENDPOINT, STORAGE_KEY: STORAGE_KEY, MAX_STORED: MAX_STORED, MAX_SENT: MAX_SENT, loadMessages: loadMessages, mount: mount });
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(document); });
    else mount(document);
  }
})(typeof window !== 'undefined' ? window : globalThis);
