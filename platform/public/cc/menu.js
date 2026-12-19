/* /cc 필수 6개 카테고리 메뉴 (dashboard.html)
 *
 * 카테고리 정의·순서는 menu-model.js에 있고, 이 파일은 탭 전환·해시 주소·
 * 키보드 이동만 맡는다. 화면의 데이터를 불러오거나 바꾸지 않는다.
 *
 *   탭 클릭            → 해당 패널만 보이고 주소는 #카테고리로 바뀐다
 *   #orders 같은 주소  → 그 카테고리를 연다
 *   #pipeline 같은 주소 → 그 요소가 들어 있는 카테고리를 연 뒤 그 요소로 스크롤
 *   ←/→/Home/End       → 탭 사이를 옮긴다(roving tabindex)
 *
 * 다른 스크립트(pipeline.js)가 다른 카테고리의 요소로 안내할 때는
 * window.KorualCcMenu.reveal(element) 또는 show(id)를 쓴다.
 */
import { CATEGORIES, DEFAULT_CATEGORY, resolveRoute } from './menu-model.js';

const doc = document;
const known = new Set(CATEGORIES.map((category) => category.id));
const tabs = Array.from(doc.querySelectorAll('[data-category-tab]'));
const panels = Array.from(doc.querySelectorAll('[data-category-panel]'));
let current = '';

function tabFor(id) {
  return tabs.filter((tab) => tab.getAttribute('data-category-tab') === id)[0] || null;
}

function panelFor(id) {
  return panels.filter((panel) => panel.getAttribute('data-category-panel') === id)[0] || null;
}

function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (error) {
    return false;
  }
}

function show(id, options) {
  const opt = options || {};
  const category = known.has(id) ? id : DEFAULT_CATEGORY;
  const target = panelFor(category);
  if (!target) return false;
  current = category;

  tabs.forEach((tab) => {
    const on = tab.getAttribute('data-category-tab') === category;
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
    if (on && opt.focus) tab.focus();
    if (on && opt.scrollTab) {
      try { tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (error) { /* 스크롤은 덤이다 */ }
    }
  });
  panels.forEach((panel) => {
    panel.hidden = panel.getAttribute('data-category-panel') !== category;
  });

  if (opt.hash !== false) {
    const next = '#' + category;
    if (location.hash !== next) {
      try { history.replaceState(null, '', next); } catch (error) { location.hash = category; }
    }
  }
  doc.dispatchEvent(new CustomEvent('cc:category', { detail: { category: category } }));
  return true;
}

function scrollToElement(element) {
  if (!element || typeof element.scrollIntoView !== 'function') return;
  element.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

function openFromHash() {
  const route = resolveRoute(location.hash);
  if (route.category) {
    show(route.category, { hash: false });
    return;
  }
  const anchor = route.anchor ? doc.getElementById(route.anchor) : null;
  const panel = anchor ? anchor.closest('[data-category-panel]') : null;
  const id = panel ? panel.getAttribute('data-category-panel') : DEFAULT_CATEGORY;
  show(id, { hash: false });
  if (anchor) {
    requestAnimationFrame(function () { scrollToElement(anchor); });
  }
}

function moveFocus(fromTab, key) {
  const index = tabs.indexOf(fromTab);
  if (index === -1) return;
  let next = index;
  if (key === 'ArrowRight' || key === 'ArrowDown') next = (index + 1) % tabs.length;
  else if (key === 'ArrowLeft' || key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length;
  else if (key === 'Home') next = 0;
  else if (key === 'End') next = tabs.length - 1;
  else return;
  const target = tabs[next];
  if (target) show(target.getAttribute('data-category-tab'), { focus: true, scrollTab: true });
}

tabs.forEach((tab) => {
  tab.addEventListener('click', function () {
    const id = tab.getAttribute('data-category-tab');
    show(id, { scrollTab: true });
    if (window.scrollY > 120) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  });
  tab.addEventListener('keydown', function (event) {
    if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].indexOf(event.key) === -1) return;
    event.preventDefault();
    moveFocus(tab, event.key);
  });
});

window.addEventListener('hashchange', openFromHash);

window.KorualCcMenu = Object.freeze({
  show: function (id, options) { return show(id, options); },
  reveal: function (element) {
    const panel = element && element.closest ? element.closest('[data-category-panel]') : null;
    if (!panel) return '';
    const id = panel.getAttribute('data-category-panel');
    show(id, {});
    return id;
  },
  current: function () { return current; },
  ids: Object.freeze(CATEGORIES.map((category) => category.id))
});

openFromHash();
