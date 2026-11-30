// sheet.js
// A bottom sheet: a panel that slides up from the bottom of the screen over the page.
// Good for phones because it keeps you in context and is easy to reach with a thumb.
//
//   const sheet = openSheet({ title: 'Bench Press', build: (body, close) => { ... } });
//
// It closes when you tap the dark area, press Escape, tap the X, or press the phone's Back button.

import { h } from './dom.js';
import { icon } from './icons.js';

let current = null; // only one sheet at a time

/**
 * @param title    heading shown at the top
 * @param build    function(bodyElement, close) that fills the sheet
 * @param onClose  called once after the sheet has closed
 */
export function openSheet({ title, build, onClose }) {
  // A sheet opened from another one takes over its history entry, so the Back button still closes it
  // (going back here would close the new sheet as soon as it opens).
  const handoff = !!current;
  if (current) current.close(true);

  const opener = document.activeElement;
  const body = h('div', { class: 'sheet-body' });
  const closeBtn = h('button', { class: 'icon-btn small', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 20));
  const grab = h('div', { class: 'sheet-grab', 'aria-hidden': 'true' });
  const head = h('div', { class: 'sheet-head' }, h('h2', { class: 'sheet-title' }, title), closeBtn);
  const panel = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    grab,
    head,
    body
  );
  const backdrop = h('div', { class: 'sheet-backdrop', onclick: () => close() });
  const root = h('div', { class: 'sheet-root' }, backdrop, panel);

  let closed = false;
  let poppedByBrowser = false;

  function close(replaced) {
    // `replaced` is true only from openSheet (a new sheet took over); a click event passed in counts as false
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('popstate', onPop);
    // If we pushed a history entry for this sheet and the user didn't already use Back, remove it.
    if (replaced !== true && !poppedByBrowser && history.state && history.state.tickfitSheet) history.back();
    panel.classList.remove('dragging');
    panel.style.transform = '';
    backdrop.style.opacity = '';
    root.classList.remove('open');
    root.classList.add('closing');
    document.body.classList.remove('no-scroll');
    let removed = false;
    const done = () => {
      if (removed) return;
      removed = true;
      root.remove();
    };
    panel.addEventListener('transitionend', (e) => e.target === panel && done(), { once: true });
    setTimeout(done, replaced === true ? 60 : 340);
    if (current && current.root === root) current = null;
    if (opener && opener.focus && document.contains(opener)) opener.focus({ preventScroll: true });
    if (onClose) onClose();
  }

  // Swipe down on the grab handle, header, or scrolled-to-top body to dismiss the sheet
  let dragId = null;
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let dy = 0;
  let vy = 0;
  let dragging = false;

  const canStartDrag = (target) => {
    if (target.closest('button, a, input, textarea, select, [role="slider"]')) return false;
    if (grab.contains(target) || head.contains(target)) return true;
    return body.contains(target) && body.scrollTop <= 0;
  };
  panel.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || !canStartDrag(e.target)) return;
    dragId = e.pointerId;
    startY = lastY = e.clientY;
    lastT = performance.now();
    dy = 0;
    vy = 0;
    dragging = false;
  });
  panel.addEventListener('pointermove', (e) => {
    if (e.pointerId !== dragId) return;
    const my = e.clientY - startY;
    if (!dragging) {
      if (my < 10) {
        if (my < -8 && body.contains(e.target)) dragId = null; // scrolling the sheet content normally
        return;
      }
      if (body.contains(e.target) && body.scrollTop > 0) return void (dragId = null);
      dragging = true;
      panel.setPointerCapture(dragId);
      panel.classList.add('dragging');
    }
    const now = performance.now();
    const dt = Math.max(1, now - lastT);
    vy = (e.clientY - lastY) / dt;
    lastY = e.clientY;
    lastT = now;
    dy = Math.max(0, my);
    panel.style.transform = `translateY(${dy}px)`;
    backdrop.style.opacity = String(Math.max(0, 1 - dy / 360));
  });
  const endDrag = (e) => {
    if (e.pointerId !== dragId) return;
    dragId = null;
    if (!dragging) return;
    panel.classList.remove('dragging');
    if (dy > 100 || (dy > 36 && vy > 0.55)) {
      close();
    } else {
      panel.style.transform = '';
      backdrop.style.opacity = '';
    }
  };
  panel.addEventListener('pointerup', endDrag);
  panel.addEventListener('pointercancel', endDrag);

  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const onPop = () => {
    poppedByBrowser = true; // the phone's Back button already removed our history entry
    close();
  };

  document.body.append(root);
  document.body.classList.add('no-scroll');
  document.addEventListener('keydown', onKey);
  if (!(handoff && history.state && history.state.tickfitSheet)) history.pushState({ tickfitSheet: true }, '');
  window.addEventListener('popstate', onPop);
  build(body, close);
  requestAnimationFrame(() => {
    root.classList.add('open');
    closeBtn.focus({ preventScroll: true });
  });

  current = { root, close };
  return { close };
}
