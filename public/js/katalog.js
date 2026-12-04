// Katalog na úvodní stránce: produkty z databáze, ceny jen přihlášeným a schváleným zákazníkům
import {
  auth, db, esc, SKUPINY, ZNACKY, onAuthStateChanged,
  doc, getDoc, collection, getDocs, query, where
} from './fb.js';

const $ = id => document.getElementById(id);
let produkty = [], cenik = null, vlastni = {}, stav = 'host';
const fotky = new Map();
const kc = n => n.toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';

async function start() {
  try {
    const s = await getDocs(query(collection(db, 'products'), where('aktivni', '==', true)));
    produkty = s.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch { return; }
  if (!produkty.length) return;               // dokud nejsou produkty, zůstává ukázka

  // filtr: značka + skupina; typ stroje nahradí hledání v textu
  $('brand').innerHTML = '<option value="">Všechny značky</option>' + ZNACKY.map(b => `<option>${esc(b)}</option>`).join('');
  $('grp').innerHTML = '<option value="">Všechny skupiny</option>' + SKUPINY.map(g => `<option>${esc(g)}</option>`).join('');
  $('type').closest('div').innerHTML = '<label for="type">Stroj nebo OEM číslo</label><input id="type" type="search" placeholder="např. Juwel, 3374100" style="width:100%;font:16px Inter,sans-serif;min-height:48px;border-radius:6px;border:1px solid #4f7a60;background:#10301f;color:#fff;padding:0 12px">';
  $('type').addEventListener('input', () => window.agriShow());
  document.querySelector('#stroj .note').innerHTML = 'Ceny vidí registrovaní zákazníci po schválení účtu. <a href="ucet.html#registrace">Zaregistrujte se</a> nebo se <a href="ucet.html">přihlaste</a>.';
  document.querySelectorAll('.cat span').forEach(sp => { sp.textContent = 'Zobrazit díly'; });
  document.querySelectorAll('.cat').forEach(a => a.addEventListener('click', () => { const g = a.querySelector('h3').textContent; $('grp').value = SKUPINY.includes(g) ? g : ''; window.agriShow(); }));
  window.agriShow = show;
  show();
  onAuthStateChanged(auth, ceny);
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
  const dnes = new Date().toISOString().slice(0, 10), v = vlastni[p.id];
  if (v?.price != null && (!v.validTo || v.validTo >= dnes) && (!v.validFrom || v.validFrom <= dnes)) return v.price;
  return cenik?.[p.id] ?? null;
}

function show() {
  const b = $('brand').value, g = $('grp').value, q = (($('type').value || '') + ' ' + ($('q').value || '')).trim().toLowerCase();
  const list = produkty.filter(p => (!b || (p.znacky || []).includes(b)) && (!g || p.skupina === g) &&
    (!q || q.split(/\s+/).every(w => [p.kod, p.nazev, (p.oem || []).join(' '), (p.znacky || []).join(' '), p.stroje, p.popis].join(' ').toLowerCase().includes(w))))
    .sort((x, y) => String(x.nazev).localeCompare(String(y.nazev), 'cs'));
  const res = $('res');
  if (!list.length) { res.innerHTML = '<p class="note" style="grid-column:1/-1">Pro tento výběr zatím nemáme díly. Napište nám, díl rádi dohledáme.</p>'; return; }
  res.innerHTML = list.slice(0, 60).map(p => {
    const c = stav === 'schvalen' ? cena(p) : null;
    const pr = stav === 'schvalen' ? (c != null ? `<div class="pr">${kc(c)} <small style="display:inline;color:#b3c7ba">bez DPH</small></div>` : '<div class="pr" style="font-size:14px">Cena na dotaz</div>')
      : stav === 'ceka' ? '<div class="pr" style="font-size:14px">Ceny po schválení účtu</div>' : '<a class="pr" href="ucet.html">Cena po přihlášení</a>';
    return `<div class="part">${p.maFoto ? `<img data-foto="${esc(p.id)}" alt="${esc(p.nazev)}" loading="lazy">` : ''}<b>${esc(p.nazev)}</b>
      <small>${esc([(p.znacky || []).join(', '), p.stroje].filter(Boolean).join(' · '))}</small>
      <span class="oem">Kód ${esc(p.kod)}${p.oem?.length ? ' · OEM ' + esc(p.oem.join(', ')) : ''}</span>${pr}</div>`;
  }).join('') + (list.length > 60 ? `<p class="note" style="grid-column:1/-1">Zobrazeno 60 z ${list.length} dílů, upřesněte výběr.</p>` : '');
  res.querySelectorAll('img[data-foto]').forEach(nactiFoto);
}

async function nactiFoto(img) {
  const id = img.dataset.foto;
  if (!fotky.has(id)) fotky.set(id, getDoc(doc(db, 'productImages', id)).then(s => s.data()?.data || null).catch(() => null));
  const src = await fotky.get(id);
  if (src) img.src = src; else img.remove();
}

start();
