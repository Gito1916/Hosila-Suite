// Pricing page currency/term toggle, Holiday Lifetime Promo & Contact Sales routing
const currencyBtns = document.querySelectorAll('[data-currency-btn]');
const termBtns = document.querySelectorAll('[data-term-btn]');
const quickTermBtns = document.querySelectorAll('[data-select-term]');
const priceDisplays = document.querySelectorAll('[data-price-display]');
const regularPrices = document.querySelectorAll('[data-regular-price]');
const termSuffixes = document.querySelectorAll('[data-term-suffix]');
const termNotes = document.querySelectorAll('[data-term-note]');
const buyLinks = document.querySelectorAll('[data-contact-buy]');

const SUFFIX_MAP = { monthly: '/ month', yearly: '/ year', lifetime: 'one-time' };
const NOTE_MAP = {
  monthly: '30-day full-access license',
  yearly: '1-year full-access license (save 2 months)',
  lifetime: 'Holiday Promo · One-time Lifetime license',
};

const params = new URLSearchParams(window.location.search);
const initialTerm = params.get('term');
let activeCurrency = params.get('currency') === 'USD' ? 'USD' : 'NGN';
let activeTerm = ['monthly', 'yearly', 'lifetime'].includes(initialTerm || '') ? initialTerm : 'lifetime';

function syncPricingUI() {
  currencyBtns.forEach((b) => {
    const isAct = (b.dataset.currencyBtn || 'NGN') === activeCurrency;
    b.classList.toggle('is-active', isAct);
    b.setAttribute('aria-pressed', String(isAct));
  });

  termBtns.forEach((b) => {
    const isAct = (b.dataset.termBtn || 'yearly') === activeTerm;
    b.classList.toggle('is-active', isAct);
    b.setAttribute('aria-pressed', String(isAct));
  });

  priceDisplays.forEach((el) => {
    const key = `${activeCurrency.toLowerCase()}${activeTerm.charAt(0).toUpperCase()}${activeTerm.slice(1)}`;
    if (el.dataset[key]) el.textContent = el.dataset[key];
  });

  regularPrices.forEach((el) => {
    const isLifetime = activeTerm === 'lifetime';
    el.hidden = !isLifetime;
    if (isLifetime) {
      const regKey = activeCurrency === 'USD' ? 'regularUsd' : 'regularNgn';
      if (el.dataset[regKey]) el.textContent = el.dataset[regKey];
    }
  });

  termSuffixes.forEach((el) => {
    el.textContent = SUFFIX_MAP[activeTerm];
  });

  termNotes.forEach((el) => {
    el.textContent = NOTE_MAP[activeTerm];
    el.classList.toggle('badge-mint', activeTerm === 'lifetime');
  });

  buyLinks.forEach((link) => {
    const product = link.getAttribute('data-contact-buy') || 'hosila-pms';
    const promoQuery = activeTerm === 'lifetime' ? '&promo=holiday250k' : '';
    link.setAttribute(
      'href',
      `/contact?product=${encodeURIComponent(product)}&term=${encodeURIComponent(activeTerm)}&intent=license${promoQuery}`
    );
  });
}

currencyBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    activeCurrency = btn.dataset.currencyBtn || 'NGN';
    syncPricingUI();
  });
});

termBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    activeTerm = btn.dataset.termBtn || 'yearly';
    syncPricingUI();
  });
});

quickTermBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('data-select-term');
    if (next && ['monthly', 'yearly', 'lifetime'].includes(next)) {
      activeTerm = next;
      syncPricingUI();
      document.getElementById('pricing-cards')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
});

syncPricingUI();
