/* KORUAL 운영 시뮬에이터 화면 제어. 계산은 simulator-model.js가 맡는다. */
import { calculate, presets, fields } from './simulator-model.js';

const $ = (id) => document.getElementById(id);
const number = (n) => n.toLocaleString('ko-KR');
const won = (n) => number(n) + '원';

let values = { ...presets.life };
let stage = 0;
let timer = null;
const names = ['요청', '매칭', '예약·구매', '완료', '정산'];
const notes = [
  '고객 요청을 접수하는 단계입니다.',
  '조건에 맞는 후보를 확보한 단계입니다.',
  '후보 중 예약·구매로 전환된 건수를 계산합니다.',
  '취소를 제외한 완료 거래를 계산합니다.',
  '플랫폼 매출과 입력한 비용을 정산합니다.',
];

function fieldText(key, unit) {
  return number(values[key]) + unit;
}

function buildFields() {
  $('fields').replaceChildren();
  for (const [key, label, min, max, step, unit] of fields) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const l = document.createElement('label');
    l.htmlFor = 'input-' + key;
    l.append(document.createTextNode(label));
    const out = document.createElement('output');
    out.id = 'output-' + key;
    out.htmlFor = 'input-' + key;
    l.append(out);
    const input = document.createElement('input');
    input.id = 'input-' + key;
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.step = step;
    input.value = values[key];
    input.setAttribute('aria-valuetext', fieldText(key, unit));
    input.addEventListener('input', () => {
      values[key] = Number(input.value);
      stop();
      stage = 0;
      render();
    });
    wrap.append(l, input);
    $('fields').append(wrap);
  }
}

function stop() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function advance() {
  if (stage < 5) {
    stage++;
    render();
  }
  if (stage === 5) {
    stop();
    render();
  }
}

function render() {
  const r = calculate(values);
  for (const [key, , , , , unit] of fields) {
    const text = fieldText(key, unit);
    $('output-' + key).textContent = text;
    $('input-' + key).setAttribute('aria-valuetext', text);
  }
  const amounts = [
    number(values.leads) + '건',
    number(r.matched) + '건',
    number(r.booked) + '건',
    number(r.completed) + '건',
    won(r.revenue),
  ];
  const diagram = $('diagram');
  diagram.replaceChildren();
  names.forEach((name, i) => {
    const node = document.createElement('div');
    node.className = 'node' + (stage > i + 1 ? ' done' : stage === i + 1 ? ' active' : '');
    const orb = document.createElement('div');
    orb.className = 'orb';
    orb.textContent = stage > i + 1 ? '✓' : String(i + 1).padStart(2, '0');
    const b = document.createElement('b');
    b.textContent = name;
    const s = document.createElement('small');
    s.textContent = stage > i ? amounts[i] : '대기';
    node.append(orb, b, s);
    diagram.append(node);
  });
  $('stageLabel').textContent = stage === 0 ? '대기 / 0' : names[stage - 1] + ' / ' + stage;
  $('stageText').textContent =
    stage === 0 ? '운영 조건을 설정하고 시뮬레이션을 시작하세요.' : notes[stage - 1];
  const meter = $('progress').parentElement;
  $('progress').style.width = stage * 20 + '%';
  meter.setAttribute('aria-valuenow', String(stage));
  meter.setAttribute('aria-valuetext', stage === 0 ? '대기' : names[stage - 1] + ' 단계, 5단계 중 ' + stage + '단계');
  $('next').disabled = stage === 5 || timer !== null;
  $('run').disabled = stage === 5 || timer !== null;
  $('completed').textContent = number(r.completed) + '건';
  $('gmv').textContent = won(r.gmv);
  $('revenue').textContent = won(r.revenue);
  $('profit').textContent = won(r.profit);
  $('profit').className = r.profit < 0 ? 'loss' : 'gain';
  $('formula').textContent =
    '매출 ' + won(r.revenue) + ' − 변동비 ' + won(r.variable) + ' − 고정비 ' + won(values.fixed) + ' = ' + won(r.profit) + ' (가정 기반 예상치)';
  $('bep').textContent =
    r.bep === null
      ? '손익분기: 완료 거래 1건당 기여이익이 ' + won(r.perDeal) + '이라 고정비를 회수할 수 없습니다.'
      : '손익분기 완료 거래 ' + number(r.bep) + '건 (1건당 기여이익 ' + won(r.perDeal) + ') · 현재 ' +
        number(r.completed) + '건 ' + (r.profit >= 0 ? '흑자' : '적자');
  $('events').replaceChildren();
  if (stage === 0) {
    const li = document.createElement('li');
    li.textContent = '아직 실행된 단계가 없습니다.';
    $('events').append(li);
  } else {
    for (let i = 0; i < stage; i++) {
      const li = document.createElement('li');
      const b = document.createElement('b');
      b.textContent = String(i + 1).padStart(2, '0');
      li.append(b, document.createTextNode(names[i] + ' · ' + amounts[i]));
      $('events').append(li);
    }
  }
}

$('scenario').addEventListener('change', () => {
  stop();
  stage = 0;
  values = { ...presets[$('scenario').value] };
  buildFields();
  render();
});
$('next').addEventListener('click', advance);
$('run').addEventListener('click', () => {
  if (timer !== null || stage === 5) return;
  timer = setInterval(advance, 700);
  advance();
});
$('reset').addEventListener('click', () => {
  stop();
  stage = 0;
  values = { ...presets[$('scenario').value] };
  buildFields();
  render();
});

buildFields();
render();
