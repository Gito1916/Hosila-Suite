import { initHeroStage } from './hero-stage.js';

initHeroStage();

function wrapIndex(i, n) {
  return ((i % n) + n) % n;
}

function circularDelta(index, pos, n) {
  let d = ((index - pos) % n + n) % n;
  if (d > n / 2) d -= n;
  return d;
}

function initCarousel3D(root) {
  const viewport = root.querySelector('[data-c3d-viewport]');
  const slides = Array.from(root.querySelectorAll('[data-c3d-slide]'));
  const dots = Array.from(root.querySelectorAll('[data-c3d-dot]'));
  const prevBtn = root.querySelector('[data-c3d-prev]');
  const nextBtn = root.querySelector('[data-c3d-next]');
  const captionEl = root.querySelector('[data-c3d-caption]');
  const statusEl = root.querySelector('[data-c3d-status]');
  const n = slides.length;

  if (!viewport || !n) return () => {};

  let target = 0;
  let pos = 0;
  let vel = 0;
  let rafId = 0;
  let lastTime = 0;

  let dragging = false;
  let dragMoved = false;
  let pointerId = null;
  let startX = 0;
  let startPos = 0;
  let samples = [];

  function activeIndex() {
    return wrapIndex(Math.round(target), n);
  }

  function updateMetadata() {
    const idx = activeIndex();
    const label = slides[idx]?.getAttribute('data-slide-label') || `Screen ${idx + 1}`;
    if (captionEl) captionEl.textContent = `${label} · ${idx + 1} / ${n}`;
    if (statusEl) statusEl.textContent = `${label}, slide ${idx + 1} of ${n}`;

    dots.forEach((dot, i) => {
      const act = i === idx;
      dot.classList.toggle('is-active', act);
      dot.setAttribute('aria-selected', String(act));
    });
  }

  function render() {
    const isNarrow = (viewport.clientWidth || window.innerWidth) < 640;
    const spreadPct = isNarrow ? 34 : 48;
    const depthPx = isNarrow ? 130 : 190;
    const nearest = wrapIndex(Math.round(pos), n);

    slides.forEach((slide, i) => {
      const d = circularDelta(i, pos, n);
      const absD = Math.abs(d);
      const tx = d * spreadPct;
      const tz = -absD * depthPx;
      const ry = Math.max(-38, Math.min(38, -d * 24));
      const scale = Math.max(0.64, 1 - absD * 0.18);
      const opacity = Math.max(0.28, 1 - absD * 0.32);
      const bright = Math.max(0.62, 1 - absD * 0.18);
      const z = Math.round(20 - absD * 5);

      slide.style.transform = `translateX(${tx.toFixed(2)}%) translateZ(${tz.toFixed(1)}px) rotateY(${ry.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
      slide.style.opacity = opacity.toFixed(3);
      slide.style.filter = absD < 0.08 ? 'none' : `brightness(${bright.toFixed(3)})`;
      slide.style.zIndex = String(z);

      const isCenter = i === nearest && absD < 0.45;
      slide.classList.toggle('is-center', isCenter);
      slide.setAttribute('aria-hidden', String(i !== nearest));
    });
  }

  function step(now) {
    if (!lastTime) lastTime = now;
    const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000));
    lastTime = now;

    if (document.documentElement.dataset.motion === 'paused') {
      pos = target;
      vel = 0;
      render();
      rafId = 0;
      lastTime = 0;
      return;
    }

    const stiffness = 175;
    const damping = 26; // critically damped: zero jarring overshoot, smooth settle
    const force = (target - pos) * stiffness - vel * damping;
    vel += force * dt;
    pos += vel * dt;

    render();

    if (Math.abs(target - pos) < 0.001 && Math.abs(vel) < 0.002) {
      pos = target;
      vel = 0;
      render();
      rafId = 0;
      lastTime = 0;
      return;
    }

    rafId = requestAnimationFrame(step);
  }

  function startSpring() {
    if (dragging) return;
    if (document.documentElement.dataset.motion === 'paused') {
      pos = target;
      vel = 0;
      render();
      return;
    }
    if (!rafId) {
      lastTime = 0;
      rafId = requestAnimationFrame(step);
    }
  }

  function goToIndex(nextIdx, initialVel = 0) {
    const current = Math.round(pos);
    const delta = circularDelta(nextIdx, wrapIndex(current, n), n);
    target = current + delta;
    if (initialVel) vel = initialVel;
    updateMetadata();
    startSpring();
  }

  function stepBy(delta) {
    target = Math.round(target) + delta;
    updateMetadata();
    startSpring();
  }

  slides.forEach((slide, i) => {
    slide.addEventListener('click', (e) => {
      if (dragMoved) return;
      if (!slide.classList.contains('is-center')) {
        e.preventDefault();
        goToIndex(i);
      }
    });
  });

  prevBtn?.addEventListener('click', () => stepBy(-1));
  nextBtn?.addEventListener('click', () => stepBy(1));
  dots.forEach((dot, i) => {
    dot.addEventListener('click', () => goToIndex(i));
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepBy(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepBy(-1);
    }
  });

  viewport.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const targetEl = e.target instanceof Element ? e.target : null;
    if (targetEl?.closest('[data-open-dialog], button, a')) return;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      lastTime = 0;
    }

    dragging = true;
    dragMoved = false;
    pointerId = e.pointerId;
    startX = e.clientX;
    startPos = pos;
    vel = 0;
    samples = [{ t: performance.now(), x: e.clientX }];
    viewport.classList.add('is-dragging');
    try {
      viewport.setPointerCapture(pointerId);
    } catch {}
  });

  viewport.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 6) dragMoved = true;

    const dragScale = Math.max(180, (viewport.clientWidth || 400) * 0.42);
    pos = startPos - dx / dragScale;

    const now = performance.now();
    samples.push({ t: now, x: e.clientX });
    if (samples.length > 6) samples.shift();

    render();
  });

  function finishDrag(e) {
    if (!dragging || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
    dragging = false;
    viewport.classList.remove('is-dragging');
    try {
      if (pointerId !== null) viewport.releasePointerCapture(pointerId);
    } catch {}

    const dragScale = Math.max(180, (viewport.clientWidth || 400) * 0.42);
    const oldest = samples[0];
    const newest = samples[samples.length - 1];
    let releaseVel = 0;
    if (oldest && newest && newest.t > oldest.t) {
      const pxPerSec = ((newest.x - oldest.x) / (newest.t - oldest.t)) * 1000;
      releaseVel = Math.max(-6, Math.min(6, -pxPerSec / dragScale));
    }

    if (dragMoved) {
      // Project slight momentum forward before snapping to nearest slide
      const projected = pos + releaseVel * 0.14;
      target = Math.round(projected);
      vel = releaseVel;
      updateMetadata();
    }
    startSpring();

    // Prevent click-to-focus firing right after drag release
    if (dragMoved) {
      setTimeout(() => {
        dragMoved = false;
      }, 40);
    }
  }

  viewport.addEventListener('pointerup', finishDrag);
  viewport.addEventListener('pointercancel', finishDrag);

  window.addEventListener('resize', render);

  updateMetadata();
  render();
  return () => {
    updateMetadata();
    render();
  };
}

const carouselRefreshers = new Map();
document.querySelectorAll('[data-showcase-panel]').forEach((panel) => {
  const key = panel.getAttribute('data-showcase-panel');
  const root = panel.querySelector('[data-carousel-3d]');
  if (key && root) {
    carouselRefreshers.set(key, initCarousel3D(root));
  }
});

const appBtns = document.querySelectorAll('[data-showcase-app]');
const appPanels = document.querySelectorAll('[data-showcase-panel]');

appBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.getAttribute('data-showcase-app');
    appBtns.forEach((b) => {
      const active = b.getAttribute('data-showcase-app') === target;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    appPanels.forEach((p) => {
      p.hidden = p.getAttribute('data-showcase-panel') !== target;
    });
    if (target && carouselRefreshers.has(target)) {
      carouselRefreshers.get(target)();
    }
  });
});
