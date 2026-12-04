// Katalog na úvodní stránce: produkty z databáze, detail produktu, ceny jen přihlášeným a schváleným zákazníkům
import {
  auth, db, esc, SKUPINY, ZNACKY, onAuthStateChanged,
  doc, getDoc, collection, getDocs, query, where
} from './fb.js';

const $ = id => document.getElementById(id);
let produkty = [], cenik = null, vlastni = {}, stav = 'host';
const nahledy = new Map();
const kc = n => n.toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';
const oemText = o => (o || []).map(x => typeof x === 'string' ? x : [x.vyrobce, x.cislo].filter(Boolean).join(' ')).join(', ');
const strojeText = s => (s || []).map(x => typeof x === 'string' ? x : [x.znacka, x.typ].filter(Boolean).join(' ')).join(', ');
const dnes = () => new Date().toISOString().slice(0, 10);

async function start() {
  try {
    const s = await getDocs(query(collection(db, 'products'), where('aktivni', '==', true)));
    produkty = s.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch { return; }
  if (!produkty.length) return;               // dokud nejsou produkty, zůstává ukázka

  $('brand').innerHTML = '<option value="">Všechny značky</option>' + ZNACKY.map(b => `<option>${esc(b)}</option>`).join('');
  $('grp').innerHTML = '<option value="">Všechny skupiny</option>' + SKUPINY.map(g => `<option>${esc(g)}</option>`).join('');
  $('type').closest('div').innerHTML = '<label for="type">Stroj nebo originální číslo</label><input id="type" type="search" placeholder="např. Terrano, 23001234" style="width:100%;font:16px Inter,sans-serif;min-height:48px;border-radius:6px;border:1px solid #4f7a60;background:#10301f;color:#fff;padding:0 12px">';
  $('type').addEventListener('input', () => window.agriShow());
  document.querySelector('#stroj .note').innerHTML = 'Ceny vidí registrovaní zákazníci po schválení účtu. <a href="ucet.html#registrace">Zaregistrujte se</a> nebo se <a href="ucet.html">přihlaste</a>.';
  document.querySelectorAll('.cat span').forEach(sp => { sp.textContent = 'Zobrazit díly'; });
  document.querySelectorAll('.cat').forEach(a => a.addEventListener('click', () => { const g = a.querySelector('h3').textContent; $('grp').value = SKUPINY.includes(g) ? g : ''; window.agriShow(); }));
  $('res').addEventListener('click', e => { const k = e.target.closest('[data-det]'); if (k) { e.preventDefault(); detail(k.dataset.det); } });
  window.agriShow = show;
  pripravDialog();
  show();
  onAuthStateChanged(auth, ceny);
  const h = location.hash.match(/^#produkt=(.+)$/); if (h) detail(decodeURIComponent(h[1]));
}

async function ceny(u) {
  cenik = null; vlastni = {}; stav = u ? 'ceka' : 'host';
  if (u?.emailVerified) {
    try {
      const a = (await getDoc(doc(db, 'approvals', u.uid))).data();
      if (a?.approved && a.priceGroup) {
        const [c, v] = await Promise.all([getDoc(doc(db, 'priceLists', a.priceGroup)), getDocs(collection(db, 'customerPrices', u.uid, 'items'))]);
        cenik = c.data()?.prices || {};
        vlastni = Object.fromEntries(v.docs.map(d => [d.id, d.data()]));
        stav = 'schvalen';
        document.querySelector('#stroj .note').textContent = 'Ceny jsou bez DPH a platí pro váš zákaznický účet.';
      }
    } catch {}
  }
  const c = document.querySelector('.cart'); if (c && u) c.textContent = 'Můj účet';
  show();
}

function cena(p) {
  const v = vlastni[p.id];
  if (v?.price != null && (!v.validTo || v.validTo >= dnes()) && (!v.validFrom || v.validFrom <= dnes())) return { c: v.price, fix: true };
  if (p.zobrazitCenu === false) return null;
  return cenik?.[p.id] != null ? { c: cenik[p.id] } : null;
}
function cenaHtml(p, velka) {
  if (stav === 'schvalen') {
    const c = cena(p);
    return c ? `<div class="pr"${velka ? ' style="font-size:24px"' : ''}>${kc(c.c)} <small style="display:inline;color:#b3c7ba;font-size:13px">bez DPH${c.fix ? ', vaše cena' : ''}</small></div>` : '<div class="pr" style="font-size:14px">Cena na dotaz</div>';
  }
  return stav === 'ceka' ? '<div class="pr" style="font-size:14px">Ceny po schválení účtu</div>' : '<a class="pr" href="ucet.html">Cena po přihlášení</a>';
}
const sklad = p => p.skladem > 0 ? `<span style="color:#7fd39a">Skladem${p.skladem < 1000 ? ' ' + p.skladem + ' ' + esc(p.jednotka || 'ks') : ''}</span>` : p.dodaciLhuta ? `Dodání ${esc(p.dodaciLhuta)}` : '';

function show() {
  const b = $('brand').value, g = $('grp').value, q = (($('type').value || '') + ' ' + ($('q').value || '')).trim().toLowerCase();
  const list = produkty.filter(p => (!b || (p.znacky || []).includes(b)) && (!g || p.skupina === g) &&
    (!q || q.split(/\s+/).every(w => [p.kod, p.nazev, oemText(p.oem), strojeText(p.stroje), p.popis, p.skladoveCislo, p.material].join(' ').toLowerCase().includes(w))))
    .sort((x, y) => String(x.nazev).localeCompare(String(y.nazev), 'cs'));
  const res = $('res');
  if (!list.length) { res.innerHTML = '<p class="note" style="grid-column:1/-1">Pro tento výběr zatím nemáme díly. Napište nám, díl rádi dohledáme.</p>'; return; }
  res.innerHTML = list.slice(0, 60).map(p => `<div class="part">
      <a href="#produkt=${encodeURIComponent(p.id)}" data-det="${esc(p.id)}" style="text-decoration:none;color:inherit;display:block">
      ${p.maFoto ? `<img data-foto="${esc(p.id)}" alt="${esc(p.nazev)}" loading="lazy">` : ''}
      ${(p.stitky || []).length ? `<span style="display:inline-block;background:var(--or);color:#1a1a1a;font:700 11px Montserrat,sans-serif;border-radius:4px;padding:1px 6px;margin-bottom:6px">${esc(p.stitky[0])}</span>` : ''}
      <b>${esc(p.nazev)}</b>
      <small>${esc(strojeText(p.stroje))}</small>
      <span class="oem">Kód ${esc(p.kod)}${p.oem?.length ? ' · orig. ' + esc(oemText(p.oem)) : ''}</span></a>
      <small style="margin-top:6px">${sklad(p)}</small>${cenaHtml(p)}</div>`).join('') +
    (list.length > 60 ? `<p class="note" style="grid-column:1/-1">Zobrazeno 60 z ${list.length} dílů, upřesněte výběr.</p>` : '');
  res.querySelectorAll('img[data-foto]').forEach(img => nactiNahled(img, img.dataset.foto));
}

async function nactiNahled(img, id) {
  if (!nahledy.has(id)) nahledy.set(id, getDoc(doc(db, 'productImages', id)).then(s => s.data()?.data || null).catch(() => null));
  const src = await nahledy.get(id);
  if (src) img.src = src; else img.remove();
}

// ---------- detail produktu ----------
function pripravDialog() {
  const css = document.createElement('style');
  css.textContent = `#pd{border:0;border-radius:12px;padding:0;max-width:min(1000px,96vw);width:100%;background:var(--bg);color:var(--ink);box-shadow:0 20px 60px rgba(0,0,0,.4)}
#pd::backdrop{background:rgba(10,12,14,.65)}#pd .in{padding:clamp(16px,3vw,28px);display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
#pd .x{position:sticky;top:0;float:right;margin:10px;font:700 20px Inter;width:44px;height:44px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer;z-index:2}
#pd .hl{width:100%;aspect-ratio:4/3;object-fit:contain;background:#fff;border-radius:8px}#pd .th{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
#pd .th img{width:64px;height:52px;object-fit:contain;background:#fff;border-radius:6px;border:2px solid var(--line);cursor:pointer}#pd .th img[aria-current]{border-color:var(--or)}
#pd h2{font-size:clamp(22px,2.6vw,30px)}#pd table{width:100%;border-collapse:collapse;font-size:15px}#pd td,#pd th{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
#pd th{color:var(--soft);font-weight:500;width:42%}#pd h3{margin:18px 0 8px}#pd .pr{color:var(--or2);font:800 22px Montserrat,sans-serif;margin:10px 0}
#pd .rel{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}#pd .rel a{display:block;border:1px solid var(--line);border-radius:8px;padding:10px;text-decoration:none;font-size:14px}
#pd .rel a:hover{border-color:var(--or)}@media(max-width:760px){#pd .in{grid-template-columns:minmax(0,1fr)}}`;
  document.head.append(css);
  document.body.insertAdjacentHTML('beforeend', '<dialog id="pd" aria-labelledby="pdT"><button class="x" type="button" aria-label="Zavřít">✕</button><div id="pdB"></div></dialog>');
  const d = $('pd');
  d.querySelector('.x').onclick = () => d.close();
  d.addEventListener('click', e => { if (e.target === d) d.close(); const a = e.target.closest('[data-det]'); if (a) { e.preventDefault(); detail(a.dataset.det); } });
  d.addEventListener('close', () => { if (location.hash.startsWith('#produkt=')) history.replaceState(null, '', location.pathname); });
}

async function detail(id) {
  const p = produkty.find(x => x.id === id); if (!p) return;
  const d = $('pd'), B = $('pdB');
  history.replaceState(null, '', '#produkt=' + encodeURIComponent(id));
  const odkaz = pid => { const x = produkty.find(q => q.id === pid); return x ? `<a href="#produkt=${encodeURIComponent(x.id)}" data-det="${esc(x.id)}"><b>${esc(x.nazev)}</b><br><small class="muted">${esc(x.kod)}</small></a>` : ''; };
  const radky = [
    ['Kód AGRIFIM', p.kod], ['Skladové číslo FIMAS', p.skladoveCislo], ['Originální čísla', (p.oem || []).map(o => typeof o === 'string' ? o : `${o.vyrobce ? o.vyrobce + ': ' : ''}${o.cislo}`).join('<br>'), true],
    ['Jednotka', p.jednotka], ['Balení', p.baleni > 1 ? `${p.baleni} ${p.jednotka || 'ks'}` : ''], ['Minimální odběr', p.minOdber > 1 ? `${p.minOdber} ${p.jednotka || 'ks'}` : ''],
    ['Hmotnost', p.vaha ? `${String(p.vaha).replace('.', ',')} kg` : ''], ['Materiál', p.material], ['EAN', p.ean],
    ...(p.parametry || []).map(x => [x.nazev, x.hodnota])
  ].filter(r => r[1]);
  B.innerHTML = `<div class="in">
    <div><img class="hl" id="pdHl" alt="${esc(p.nazev)}" ${p.maFoto ? '' : 'hidden'}><div class="th" id="pdTh"></div>
      ${p.video ? `<p><a href="${esc(p.video)}" target="_blank" rel="noopener">Video k produktu</a></p>` : ''}</div>
    <div>
      <p class="muted" style="margin:0 0 6px">${esc(p.skupina || '')}${(p.stitky || []).map(s => ` · <b style="color:var(--or2)">${esc(s)}</b>`).join('')}</p>
      <h2 id="pdT">${esc(p.nazev)}</h2>
      ${cenaHtml(p, true)}
      <p style="margin:0">${sklad(p)}</p>
      ${p.popis ? `<p>${esc(p.popis).replace(/\n/g, '<br>')}</p>` : ''}
      ${(p.stroje || []).length ? `<h3>Pasuje na stroje</h3><p style="margin:0">${(p.stroje || []).map(s => esc(typeof s === 'string' ? s : [s.znacka, s.typ].filter(Boolean).join(' '))).join('<br>')}</p>` : ''}
      <h3>Technické údaje</h3><table>${radky.map(r => `<tr><th>${esc(r[0])}</th><td>${r[2] ? r[1] : esc(r[1])}</td></tr>`).join('')}</table>
    </div></div>
    <div style="padding:0 clamp(16px,3vw,28px) clamp(16px,3vw,28px)">
      ${(p.srouby || []).length ? `<h3>Vhodné šrouby a spojovací materiál</h3><div class="rel">${p.srouby.map(s => { const x = produkty.find(q => q.id === s.productId); return x ? `<a href="#produkt=${encodeURIComponent(x.id)}" data-det="${esc(x.id)}"><b>${esc(s.pocet)}×</b> ${esc(x.nazev)}<br><small class="muted">${esc(x.kod)}</small></a>` : `<a><b>${esc(s.pocet)}×</b> ${esc(s.text || '')}</a>`; }).join('')}</div>` : ''}
      ${(p.alternativy || []).length ? `<h3>Alternativní díly</h3><div class="rel">${p.alternativy.map(odkaz).join('')}</div>` : ''}
      ${(p.souvisejici || []).length ? `<h3>Související zboží</h3><div class="rel">${p.souvisejici.map(odkaz).join('')}</div>` : ''}
    </div>`;
  if (!d.open) d.showModal(); d.scrollTop = 0;
  if (p.maFoto) {
    try {
      const s = await getDocs(collection(db, 'productImages', id, 'fotky'));
      let f = s.docs.map(x => x.data()).sort((a, b) => (a.poradi ?? 0) - (b.poradi ?? 0)).map(x => x.data);
      if (!f.length) { const h = await getDoc(doc(db, 'productImages', id)); if (h.exists()) f = [h.data().data]; }
      const hl = $('pdHl'); hl.src = f[0] || '';
      if (f.length > 1) {
        $('pdTh').innerHTML = f.map((src, i) => `<img src="${src}" alt="Obrázek ${i + 1}" data-i="${i}"${i ? '' : ' aria-current="true"'}>`).join('');
        $('pdTh').querySelectorAll('img').forEach(im => im.onclick = () => { hl.src = im.src; $('pdTh').querySelectorAll('img').forEach(x => x.toggleAttribute('aria-current', x === im)); });
      }
    } catch {}
  }
}

start();
