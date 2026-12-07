// Náhledy fotek dílů v nabídkách, objednávkách a nákupních seznamech.
// Fotka = productImages/{id}.data (zmenšené WebP jako data URL). Stačí do HTML vložit nahled(productId):
// obrázek se doplní sám (hlídá ho MutationObserver), díl bez fotky ukáže prázdné políčko.
import { db, doc, getDoc } from './fb.js';

const cache = new Map();
export function fotka(id) {
  if (!id) return Promise.resolve(null);
  if (!cache.has(id)) cache.set(id, getDoc(doc(db, 'productImages', id)).then(s => s.data()?.data || null).catch(() => null));
  return cache.get(id);
}

const CSS = `.nh{width:52px;height:44px;flex:none;object-fit:contain;background:#fff;border:1px solid var(--line,#e3dfd8);border-radius:8px;vertical-align:middle}
.nh[data-prazdny]{background:var(--bg,#f7f5f1) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23b9b4ac' stroke-width='1.5'%3E%3Crect x='3' y='5' width='18' height='14' rx='2'/%3E%3Ccircle cx='9' cy='10' r='1.6'/%3E%3Cpath d='m4 18 5-5 4 4 3-3 4 4'/%3E%3C/svg%3E") center/22px no-repeat}
.nhrow{display:flex;gap:10px;align-items:center}.nhrow>span{min-width:0}`;

export const nahled = (id, alt = '') => id
  ? `<img class="nh" data-nahled="${String(id).replace(/"/g, '&quot;')}" alt="${String(alt).replace(/"/g, '&quot;')}" loading="lazy">`
  : '<img class="nh" data-prazdny alt="">';
// buňka s náhledem a textem vedle sebe
export const sNahledem = (id, html, alt = '') => `<div class="nhrow">${nahled(id, alt)}<span>${html}</span></div>`;

function dopln(root) {
  root.querySelectorAll?.('img[data-nahled]:not([data-hotovo])').forEach(img => {
    img.dataset.hotovo = '1';
    img.setAttribute('data-prazdny', '');
    fotka(img.dataset.nahled).then(src => { if (src) { img.src = src; img.removeAttribute('data-prazdny'); } });
  });
}
if (typeof document !== 'undefined' && !window.__agriNahledy) {
  window.__agriNahledy = true;
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  new MutationObserver(m => { for (const r of m) for (const n of r.addedNodes) if (n.nodeType === 1) { if (n.matches?.('img[data-nahled]')) dopln(n.parentNode); else dopln(n); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  dopln(document);
}

// Pro tisk / PDF: { productId: dataUrl } pro všechny položky dokladu
export async function fotkyProTisk(polozky) {
  const ids = [...new Set((polozky || []).map(p => p.productId).filter(Boolean))];
  const v = await Promise.all(ids.map(fotka));
  return Object.fromEntries(ids.map((id, i) => [id, v[i]]).filter(x => x[1]));
}
export const TISK_CSS = 'td.foto{width:62px;padding:4px 6px}td.foto img{width:56px;height:46px;object-fit:contain;display:block;border:1px solid #e2e0dc;border-radius:4px;background:#fff}';
export const tiskFoto = (f, id) => `<td class="foto">${f[id] ? `<img src="${f[id]}" alt="">` : ''}</td>`;
