/* Enhances the existing request form; owns no quote, booking or saved state. */
(() => {
  'use strict';
  function init() {
    const planner = window.KorualExperience;
    const form = document.getElementById('homeRequestForm');
    const hero = document.querySelector('.experience-hero');
    if (!planner || !form || !hero) return;
    const byId = id => document.getElementById(id);
    const request = byId('homeRequestInput');
    const region = byId('homeRequestRegion');
    const date = byId('homeRequestDate');
    const budget = byId('homeRequestBudget');
    const buttons = [...hero.querySelectorAll('[data-experience-scene]')];
    const paths = {
      life: '<path d="m3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9"/>',
      travel: '<path d="m21 3-6 18-4-8-8-4 18-6Zm-10 10L21 3"/>',
      wellness: '<path d="M12 21C4 18 2 12 3 7c5 0 8 4 9 8 1-4 4-8 9-8 1 5-1 11-9 14ZM12 15C8 11 8 6 12 2c4 4 4 9 0 13Z"/>'
    };
    let selected = planner.scenes[0];
    let applied = false;
    const text = () => window.KorualExperienceText?.[window.KORUAL_I18N?.getLanguage?.() || 'ko'] || window.KorualExperienceText?.ko || {};
    // Avoid churn in the platform's translation observer.
    function write(node, value) {
      if (node && node.textContent !== String(value)) {
        delete node.dataset.i18nSource;
        node.textContent = String(value);
      }
    }
    function summary() {
      const t = text();
      const result = planner.summarize({request:request.value, region:region.value, date:date.value, budget:budget.value,
        scope:[...form.querySelectorAll('#requestScopeOptions input:checked')].map(input => input.value)});
      write(byId('experienceReadyCount'), result.requiredReady + ' / 2');
      // The preparation label retains its numeric child for stable live updates.
      const preparation = byId('experiencePreparation');
      if (preparation.firstChild.nodeType === Node.TEXT_NODE && preparation.firstChild.nodeValue !== t.preparation + ' ') {
        preparation.firstChild.nodeValue = t.preparation + ' ';
      }
      write(byId('experienceOptionalNote'), t.optionalNote);
      write(byId('experienceRequestValue'), request.value.trim() ? t.filled : t.missing);
      const privateRegion = window.KorualPrivacy?.containsPrivateData(region.value);
      write(byId('experienceRegionValue'), privateRegion ? t.filled : region.value.trim() || t.missing);
      write(byId('experienceDateValue'), result.errors.date ? t.invalidDate : result.values.date ? result.fields.date : t.noDate);
      write(byId('experienceBudgetValue'), result.errors.budget ? t.invalidBudget : result.values.budget ? new Intl.NumberFormat(document.documentElement.lang, {style:'currency',currency:'KRW',maximumFractionDigits:0}).format(result.values.budget) : t.noBudget);
      for (const key of ['request','region']) hero.querySelector('[data-experience-required="' + key + '"]').classList.toggle('is-complete', !result.missing.includes(key));
      const state = result.hasInvalidOptional ? (result.errors.date ? t.invalidDate : t.invalidBudget) : result.ready ? t.ready : result.missing.length === 2 ? t.needBoth : result.missing[0] === 'request' ? t.needRequest : t.needRegion;
      write(byId('experienceReadiness'), state);
    }
    function renderScene() {
      const t = text();
      const scene = t.scenes?.[selected.id] || selected;
      const image = byId('experienceImage');
      if (image.getAttribute('src') !== selected.image) image.src = selected.image;
      image.alt = scene.imageAlt;
      write(byId('experienceTitle'), scene.title);
      write(byId('experienceAvailability'), scene.availability);
      write(byId('experienceImageNote'), t.exampleNote);
      byId('experienceScenes').setAttribute('aria-label', t.scenesLabel);
      write(byId('applyExperience').querySelector('span'), t.applyScene);
      buttons.forEach(button => {
        const id = button.dataset.experienceScene;
        button.setAttribute('aria-pressed', String(selected.id === id));
        write(button.querySelector('span'), t.scenes?.[id]?.label || id);
      });
      hero.querySelectorAll('[data-experience-text]').forEach(node => write(node, t[node.dataset.experienceText]));
      if (applied) write(byId('experienceSelectionStatus'), t.applied);
    }
    buttons.forEach((button, index) => {
      const id = button.dataset.experienceScene;
      button.replaceChildren();
      const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
      icon.setAttribute('viewBox','0 0 24 24'); icon.setAttribute('aria-hidden','true'); icon.innerHTML = paths[id];
      button.append(icon, document.createElement('span'));
      button.addEventListener('click', () => {
        selected = planner.scenes.find(scene => scene.id === id);
        applied = false;
        write(byId('experienceSelectionStatus'), '');
        renderScene();
      });
      button.addEventListener('keydown', event => {
        const movement = {ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1};
        if (!(event.key in movement) && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + movement[event.key] + buttons.length) % buttons.length;
        buttons[next].focus(); buttons[next].click();
      });
    });
    byId('applyExperience').addEventListener('click', () => {
      const t = text();
      request.value = t.scenes?.[selected.id]?.prompt || selected.prompt;
      request.dispatchEvent(new Event('input', {bubbles:true}));
      applied = true;
      write(byId('experienceSelectionStatus'), t.applied);
      summary();
      request.focus({preventScroll:true});
      if (matchMedia('(max-width:760px)').matches) form.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth',block:'start'});
    });
    form.addEventListener('input', summary);
    form.addEventListener('change', summary);
    form.addEventListener('reset', () => queueMicrotask(summary));
    // Existing service/resume shortcuts assign input values without firing input.
    document.addEventListener('click', event => {
      if(event.target.closest('[data-service],[data-home-example],[data-v3-prompt],[data-success-mission],#resumeRequest')) queueMicrotask(summary);
    });
    window.addEventListener('korual:screen-changed', summary);
    window.addEventListener('korual:language-changed', () => {renderScene(); summary();});
    const home = hero.closest('.screen-home');
    home.classList.add('experience-home');
    // Put visual discovery directly after the scene, while retaining the existing
    // detailed comparison guide and all service-map categories further below.
    const discover = home.querySelector('.new-discover');
    if(discover) hero.insertAdjacentElement('afterend', discover);
    renderScene(); summary();
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();
