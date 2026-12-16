// Synthetic scenes for the vision harness and the demo sample photos: product boxes on a shelf, drawn in HTML.
// Fictional packaging: plain coloured boxes with the catalogue name, a fake barcode and a fake lot.

export const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

export function boxHtml(p, i, extra = '') {
  const h = hue(p.name)
  const bars = Array.from({ length: 28 }, (_, k) => `<i style="display:inline-block;width:${1 + ((k * 7 + h) % 3)}px;height:34px;background:#111;margin-right:${1 + ((k * 3) % 2)}px"></i>`).join('')
  return `<div class="box" style="width:230px;height:180px;background:hsl(${h},55%,92%);border-top:16px solid hsl(${h},60%,38%);border-radius:6px;padding:10px 12px;box-sizing:border-box;box-shadow:0 8px 18px rgba(0,0,0,.35);font-family:Arial;position:relative;${extra}" data-i="${i}">
    <div style="font-weight:bold;font-size:17px;color:#222;line-height:1.15">${p.brand ? `${p.brand}<br>` : ''}${p.name}</div>
    <div style="font-size:13px;color:#555;margin-top:4px">${p.unit}</div>
    <div style="position:absolute;bottom:10px;left:12px">${bars}</div>
    <div style="position:absolute;bottom:12px;right:12px;font-size:11px;color:#333;text-align:right">LOT ${String.fromCharCode(65 + (h % 26))}${1000 + h}<br>EXP 2027-0${1 + (h % 9)}</div></div>`
}

export function scene(kind, products, c, distractor) {
  const wrap = `transform:perspective(900px) rotateY(${c.tilt}deg) rotate(${c.angle}deg) scale(${c.scale});filter:blur(${c.blur.toFixed(2)}px) brightness(${c.light.toFixed(2)})`
  const inner = kind === 'identify'
    ? boxHtml(products[0].p, 0) + (c.overlap > 0.05 ? boxHtml(distractor ?? products[0].p, 1, `position:absolute;left:${230 * (1 - c.overlap)}px;top:40px;z-index:-1`) : '')
    : products.map(({ p, packs, hidden }, i) => `<div style="display:flex;gap:6px;position:relative;margin-right:${-40 * c.overlap}px">${Array.from({ length: packs }, (_, k) => boxHtml(p, i, `width:92px;height:130px;font-size:9px;${hidden && k > 0 ? 'margin-left:-74px;filter:brightness(.7)' : ''}`)).join('')}</div>`).join('')
  return `<html><body style="margin:0;width:1280px;height:960px;overflow:hidden;background:linear-gradient(#cfc9bf,#8f8a82)">
    <div style="position:absolute;left:0;right:0;top:700px;height:260px;background:linear-gradient(#b9b2a6,#9c9589)"></div>
    <div style="position:absolute;left:40px;top:${kind === 'identify' ? 300 : 420}px;display:flex;gap:18px;align-items:flex-end;${wrap};transform-origin:50% 50%">${inner}</div></body></html>`
}

