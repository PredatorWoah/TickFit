// One small displacement texture per navigation bar, regenerated only on resize.
// Only the backdrop bends. Text, controls and touch geometry stay in their normal layer.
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
  if (!nav || !window.ResizeObserver || !window.CSS?.supports('backdrop-filter', 'url(#lens)')) return;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'absolute';
  document.body.append(svg);
  const create = (name, attrs) => {
    const el = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };
  const render = () => {
    const w = nav.offsetWidth, h = nav.offsetHeight;
    if (!w || !h || w * h > 100000 || document.documentElement.dataset.glass !== 'high') return;
    if (svg.dataset.size === w + 'x' + h) return;
    const r = Math.min(w / 2, h / 2, parseFloat(getComputedStyle(nav).borderRadius));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const map = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x + .5 - w / 2, dy = y + .5 - h / 2;
      const u = Math.max(0, Math.abs(dx) - w / 2 + r), v = Math.max(0, Math.abs(dy) - h / 2 + r);
      const m = Math.hypot(u, v), depth = r - m;
      const gain = m && depth > 0 && depth < 11 ? Math.sin(depth / 11 * Math.PI) * 105 / m : 0;
      const p = 4 * (y * w + x);
      map.data[p] = 128 - Math.sign(dx) * u * gain;
      map.data[p + 1] = 128 - Math.sign(dy) * v * gain;
      map.data[p + 3] = 255;
    }
    ctx.putImageData(map, 0, 0);
    const filter = create('filter', { id: 'glass-rim', x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' });
    filter.append(create('feImage', { href: canvas.toDataURL(), width: w, height: h, result: 'lens' }),
      create('feDisplacementMap', { in: 'SourceGraphic', in2: 'lens', scale: 22, xChannelSelector: 'R', yChannelSelector: 'G' }));
    svg.replaceChildren(filter);
    svg.dataset.size = w + 'x' + h;
    nav.style.setProperty('--rim', 'url(#glass-rim)');
  };
  new ResizeObserver(render).observe(nav);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['data-glass'] });
})();
