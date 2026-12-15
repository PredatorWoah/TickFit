(() => {
  const nav = document.querySelector('#nav,body > nav');
  const ns = 'http://www.w3.org/2000/svg';
  const ribbon = document.createElementNS(ns, 'svg');
  ribbon.setAttribute('class', 'glass-ribbon');
  ribbon.setAttribute('aria-hidden', 'true');
  ribbon.setAttribute('viewBox', '0 0 376 800');
  ribbon.setAttribute('preserveAspectRatio', 'none');
  for (let j = 0; j < 36; j++) {
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', `M-20 ${620+j*5} C ${130+j*5} 450 ${-100+j*6} ${260-j*9} 410 ${15+j*6}`);
    line.setAttribute('opacity', .12 + j/95);
    ribbon.append(line);
  }
  document.body.prepend(ribbon);
  if (!nav) return;
  // Keep ordinary clicks and keyboard activation native. Only a hold or drag
  // takes over the gesture, with a single click on release.
  const lens = document.createElement('div');
  lens.className = 'nav-lens';
  lens.setAttribute('aria-hidden', 'true');
  lens.hidden = true;
  document.body.append(lens);
  let press, suppressClick = false;
  function cancel() {
    if (!press) return;
    clearTimeout(press.timer);
    lens.hidden = true;
    press = null;
  }
  function preview(x, y) {
    const {rail, bounds, buttons} = press;
    const axis = rail ? y : x;
    const outside = x < bounds.left - 32 || x > bounds.right + (rail ? 130 : 32) ||
      y < bounds.top - (rail ? 32 : 110) || y > bounds.bottom + 32;
    const nearest = buttons.reduce((a,b) => Math.abs(axis-a.center) <= Math.abs(axis-b.center) ? a : b);
    press.dragging = true;
    lens.hidden = outside;
    if (outside) { press.choice = null; return; }
    if (press.choice !== nearest.button) {
      press.choice = nearest.button;
      const svg = press.choice.querySelector('svg');
      lens.replaceChildren(...(svg ? [svg.cloneNode(true)] : []), press.choice.textContent.trim());
    }
    const left = rail ? bounds.right + 10 : x - 56;
    const top = rail ? y - 44 : bounds.top - 100;
    lens.style.transform = 'translate3d(' + Math.max(6, Math.min(innerWidth-118, left)) + 'px,' +
      Math.max(6, Math.min(innerHeight-94, top)) + 'px,0)';
  }
  nav.addEventListener('contextmenu', e => e.preventDefault());
  nav.addEventListener('pointerdown', e => {
    const target = e.target.closest('button');
    if (!target || !e.isPrimary || e.button !== 0) return;
    cancel();
    suppressClick = false;
    const bounds = nav.getBoundingClientRect();
    const rail = bounds.height > bounds.width;
    const buttons = [...nav.querySelectorAll('button')].filter(b => b.offsetWidth).map(button => ({
      button, center: rail ? bounds.top + button.offsetTop + button.offsetHeight/2 :
        bounds.left + button.offsetLeft + button.offsetWidth/2
    }));
    if (!buttons.length) return;
    const {clientX:x, clientY:y, pointerId:id} = e;
    target.setPointerCapture(id);
    press = {x,y,id,rail,bounds,buttons,timer:setTimeout(() => preview(x,y), 230)};
  });
  nav.addEventListener('pointermove', e => {
    if (press?.id !== e.pointerId) return;
    const distance = press.rail ? e.clientY - press.y : e.clientX - press.x;
    if (!press.dragging && Math.abs(distance) < 10) return;
    clearTimeout(press.timer);
    preview(e.clientX, e.clientY);
  });
  nav.addEventListener('pointerup', e => {
    if (press?.id !== e.pointerId) return;
    if (press.dragging) {
      preview(e.clientX, e.clientY);
      suppressClick = true;
      const chosen = press.choice;
      cancel();
      chosen?.click();
    } else cancel();
  });
  nav.addEventListener('click', e => {
    if (suppressClick && e.detail) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  for (const event of ['pointercancel','lostpointercapture']) {
    nav.addEventListener(event, e => { if (press?.id === e.pointerId) cancel(); });
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
})();
