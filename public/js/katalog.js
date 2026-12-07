// Katalog na úvodní stránce: produkty z databáze, detail produktu, ceny jen přihlášeným a schváleným zákazníkům
import {
  auth, db, esc, SKUPINY, ZNACKY, onAuthStateChanged,
  doc, getDoc, collection, getDocs, query, where
} from './fb.js';
import { oblibene, SRDCE } from './oblibene.js';
import { nabidkyKVyrizeni, liskaUpozorneni, odznakAplikace } from './zakaznik.js';
import { panelDoSeznamu, mojeSeznamy } from './seznamy.js';

const $ = id => document.getElementById(id);
let produkty = [], cenik = null, vlastni = {}, stav = 'host', jenOblibene = false;
const nahledy = new Map();
const kc = n => n.toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';
const oemText = o => (o || []).map(x => typeof x === 'string' ? x : [x.vyrobce, x.cislo].filter(Boolean).join(' ')).join(', ');
// Značky dílu = značky strojů + výrobci z originálních čísel (Bednar, Farmet, Zunhammer…); bez univerzálních
const znackyDilu = p => [...new Set([...(p.znacky || []), ...(p.stroje || []).map(x => x?.znacka), ...(p.oem || []).map(x => x?.vyrobce)]
  .filter(Boolean).map(x => String(x).trim()).filter(x => x && !/^univerz/i.test(x)))];
// Hledání bez ohledu na diakritiku a velikost písmen (Vaderstad = Väderstad, Kockerling = Köckerling)
const bezDiak = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const strojeText = s => (s || []).map(x => typeof x === 'string' ? x : [x.znacka, x.typ].filter(Boolean).join(' ')).join(', ');
const dnes = () => new Date().toISOString().slice(0, 10);

async function start() {
  try {
    const s = await getDocs(query(collection(db, 'products'), where('aktivni', '==', true)));
    produkty = s.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch { produkty = []; }
  pripravOblibene();
  onAuthStateChanged(auth, hlavicka);
  if (!produkty.length) return;               // dokud nejsou produkty, zůstává ukázka

  const vsechnyZnacky = [...new Set(produkty.flatMap(znackyDilu))].sort((x, y) => x.localeCompare(y, 'cs'));
  $('brand').innerHTML = '<option value="">Všechny značky</option>' + vsechnyZnacky.map(b => `<option>${esc(b)}</option>`).join('');
  $('grp').innerHTML = '<option value="">Všechny skupiny</option>' + SKUPINY.map(g => `<option>${esc(g)}</option>`).join('');
  $('type').closest('div').innerHTML = '<label for="type">Stroj nebo originální číslo</label><input id="type" type="search" placeholder="např. Terrano, 23001234"">';
  $('type').addEventListener('input', () => window.agriShow());
  document.querySelector('#stroj .note').innerHTML = 'Ceny vidí registrovaní zákazníci po schválení účtu. <a href="ucet.html#registrace">Zaregistrujte se</a> nebo se <a href="ucet.html">přihlaste</a>.';
  document.querySelectorAll('.cat span').forEach(sp => { sp.textContent = 'Zobrazit díly'; });
  document.querySelectorAll('.cat').forEach(a => a.addEventListener('click', () => { const g = a.querySelector('h3').textContent; $('grp').value = SKUPINY.includes(g) ? g : ''; window.agriShow(); }));
  $('res').addEventListener('click', e => {
    const f = e.target.closest('[data-fav]'); if (f) { e.preventDefault(); prepniOblibeny(f.dataset.fav); return; }
    const k = e.target.closest('[data-det]'); if (k) { e.preventDefault(); detail(k.dataset.det); }
  });
  window.agriShow = show;
  pripravDialog();
  show();
  onAuthStateChanged(auth, ceny);
  onAuthStateChanged(auth, mojeStroje);
  const h = location.hash.match(/^#produkt=(.+)$/); if (h) detail(decodeURIComponent(h[1]));
  if (location.hash === '#oblibene') ukazOblibene();
}

// Lišta: přihlášený uživatel místo „Přihlásit / registrace“
async function hlavicka(u) {
  const c = document.querySelector('.cart'), m = document.querySelector('#menu .m-only');
  if (!u) { c.textContent = 'Přihlásit / registrace'; c.removeAttribute('title'); if (m) m.textContent = 'Přihlásit / registrace'; return; }
  let jmeno = u.email || 'Můj účet';
  try { const p = (await getDoc(doc(db, 'users', u.uid))).data(); if (p?.firma) jmeno = p.firma; else if (p?.jmeno) jmeno = p.jmeno; } catch {}
  const kratke = jmeno.length > 26 ? jmeno.slice(0, 25) + '…' : jmeno;
  c.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.5 20c1.2-3.8 4-5.6 7.5-5.6s6.3 1.8 7.5 5.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>${esc(kratke)}</span>`;
  c.title = `Přihlášen: ${u.email}${u.emailVerified ? '' : ' (e-mail zatím neověřen)'} · Můj účet`;
  c.setAttribute('aria-label', `Můj účet, přihlášen ${jmeno}`);
  if (m) m.textContent = `Můj účet (${kratke})`;
  // upozornění na nové cenové nabídky: číslo u „Můj účet“, lišta dole a odznak na ikoně aplikace
  const nab = await nabidkyKVyrizeni(u), nove = nab.filter(o => o.nova).length;
  if (nove) {
    c.insertAdjacentHTML('beforeend', `<b class="nb" title="Nové cenové nabídky">${nove}</b>`);
    c.title += ` · ${nove === 1 ? 'nová cenová nabídka' : nove + ' nové cenové nabídky'}`;
    if (m) m.textContent += ` · ${nove === 1 ? 'nová nabídka' : nove + ' nové nabídky'}`;
  }
  odznakAplikace(nove);
  liskaUpozorneni(nab);
}

// Stroje z nákupních seznamů zákazníka jako rychlý filtr nad výsledky
async function mojeStroje(u) {
  document.getElementById('myMach')?.remove();
  if (!u?.emailVerified) return;
  const st = [...new Map((await mojeSeznamy(u.uid)).filter(s => s.znacka || s.typ).map(s => [s.znacka + '|' + s.typ, s])).values()];
  if (!st.length) return;
  $('res').insertAdjacentHTML('beforebegin', `<div class="favbar" id="myMach"><span>Vaše stroje:</span>${st.map((s, i) => `<button class="btn soft" type="button" data-m="${i}" style="min-height:38px">${esc([s.znacka, s.typ].filter(Boolean).join(' '))}</button>`).join('')}<a href="ucet.html#ucet" style="font-size:14px">Nákupní seznamy</a></div>`);
  $('myMach').querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    const s = st[b.dataset.m];
    jenOblibene = false;
    if ([...$('brand').options].some(o => o.value === s.znacka)) $('brand').value = s.znacka;
    $('type').value = s.typ || (![...$('brand').options].some(o => o.value === s.znacka) ? s.znacka : '');
    show();
  });
}

// ---------- oblíbené ----------
const VYL = 'Vylepšení oproti originálu';
const vylepseni = p => (p.parametry || []).find(x => x.nazev === VYL)?.hodnota || '';
function pripravOblibene() {
  oblibene.on(l => {
    $('favCnt').textContent = l.length || '';
    $('favLink').setAttribute('aria-label', `Oblíbené díly${l.length ? ' (' + l.length + ')' : ''}`);
    document.querySelectorAll('[data-fav]').forEach(b => { const on = l.includes(b.dataset.fav); b.setAttribute('aria-pressed', on); b.title = on ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'; });
    if (jenOblibene && produkty.length) show();
  });
  $('favLink').addEventListener('click', e => { e.preventDefault(); ukazOblibene(); });
  $('favBack').addEventListener('click', () => { jenOblibene = false; history.replaceState(null, '', location.pathname); show(); });
}
function ukazOblibene() {
  jenOblibene = true;
  history.replaceState(null, '', '#oblibene');
  if (produkty.length) show();
  else {
    $('favBar').hidden = false;
    $('favBarTxt').textContent = 'Oblíbené díly si budete moct ukládat, jakmile zveřejníme sortiment. Stačí kliknout na srdíčko u dílu.';
    $('favBack').hidden = true;
  }
  $('stroj').scrollIntoView({ behavior: 'smooth' });
}
async function prepniOblibeny(id) {
  const on = await oblibene.toggle(id);
  const p = produkty.find(x => x.id === id);
  const live = $('favLive') || document.body.appendChild(Object.assign(document.createElement('p'), { id: 'favLive', className: 'sr' }));
  live.setAttribute('aria-live', 'polite');
  live.textContent = `${p?.nazev || 'Díl'} ${on ? 'přidán do oblíbených' : 'odebrán z oblíbených'}.`;
}
const srdce = (id, extra = '') => `<button class="fav" type="button" data-fav="${esc(id)}" aria-pressed="${oblibene.has(id)}" title="${oblibene.has(id) ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'}"${extra}>${SRDCE}<span class="sr">Oblíbený díl</span></button>`;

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
  show();
  const h = location.hash.match(/^#produkt=(.+)$/); if (h && $('pd')?.open) detail(decodeURIComponent(h[1]));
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
    return c ? `<div class="pr"${velka ? ' style="font-size:24px"' : ''}>${kc(c.c)} <small>bez DPH${c.fix ? ', vaše cena' : ''}</small></div>` : '<div class="pr wait">Cena na dotaz</div>';
  }
  return stav === 'ceka' ? '<div class="pr wait">Ceny po schválení účtu</div>' : '<a class="pr wait" href="ucet.html">Cena po přihlášení</a>';
}
// Počet kusů zákazníkům neukazujeme, jen zda je díl skladem (množství je v admin-only productAdmin)
const naSklade = p => p.naSklade ?? (p.skladem > 0);
const sklad = p => naSklade(p) ? '<span class="stock">Skladem</span>' : p.dodaciLhuta ? `Dodání ${esc(p.dodaciLhuta)}` : '';

function show() {
  const b = $('brand').value, g = $('grp').value, q = bezDiak((($('type').value || '') + ' ' + ($('q').value || '')).trim());
  const fav = oblibene.list();
  $('favBar').hidden = !jenOblibene; $('favBack').hidden = false;
  if (jenOblibene) $('favBarTxt').textContent = fav.length ? `Vaše oblíbené díly (${fav.length}).${oblibene.prihlasen() ? '' : ' Přihlaste se a seznam se vám uloží do účtu.'}` : 'Zatím nemáte žádné oblíbené díly. Přidáte je kliknutím na srdíčko u dílu.';
  const list = produkty.filter(p => (!jenOblibene || fav.includes(p.id)) && (!b || znackyDilu(p).includes(b)) && (!g || p.skupina === g) &&
    (!q || q.split(/\s+/).every(w => bezDiak([p.kod, p.nazev, oemText(p.oem), (p.oem || []).map(o => String(o?.cislo ?? o).replace(/[^0-9a-z]/gi, '')).join(' '), strojeText(p.stroje), p.popis, p.skladoveCislo, p.material, p.skupina, (p.parametry || []).map(x => x.hodnota).join(' ')].join(' ')).includes(w))))
    .sort((x, y) => String(x.nazev).localeCompare(String(y.nazev), 'cs'));
  const res = $('res');
  if (!list.length && jenOblibene) { res.innerHTML = ''; return; }
  if (!list.length) { res.innerHTML = '<p class="note" style="grid-column:1/-1">Pro tento výběr zatím nemáme díly. Napište nám, díl rádi dohledáme.</p>'; return; }
  res.innerHTML = list.map(p => `<div class="part">${srdce(p.id)}
      <a href="#produkt=${encodeURIComponent(p.id)}" data-det="${esc(p.id)}" style="text-decoration:none;color:inherit;display:block">
      ${p.maFoto ? `<img data-foto="${esc(p.id)}" alt="${esc(p.nazev)}" loading="lazy">` : ''}
      ${(p.stitky || []).length ? `<span class="tag">${esc(p.stitky[0])}</span>` : vylepseni(p) ? '<span class="tag up">Vylepšeno</span>' : ''}
      <b>${esc(p.nazev)}</b>
      <small>${esc(strojeText(p.stroje))}</small>
      <span class="oem">Kód ${esc(p.kod)}${p.oem?.length ? ' · orig. ' + esc(oemText(p.oem)) : ''}</span></a>
      <small style="margin-top:6px">${sklad(p)}</small>${cenaHtml(p)}</div>`).join('') +
    `<p class="note" style="grid-column:1/-1">Zobrazeno ${list.length} ${list.length === 1 ? 'díl' : list.length < 5 ? 'díly' : 'dílů'}.</p>`;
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
  css.textContent = `#pd{border:0;border-radius:18px;padding:0;max-width:min(1000px,96vw);width:100%;background:var(--bg);color:var(--ink);box-shadow:0 20px 60px rgba(0,0,0,.4)}
#pd::backdrop{background:rgba(10,12,14,.65)}#pd .in{padding:clamp(16px,3vw,28px);display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
#pd .x{position:sticky;top:0;float:right;margin:10px;font:700 20px Inter;width:44px;height:44px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer;z-index:2}
#pd .hl{width:100%;aspect-ratio:4/3;object-fit:contain;background:#fff;border-radius:8px}#pd .th{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
#pd .th img{width:64px;height:52px;object-fit:contain;background:#fff;border-radius:6px;border:2px solid var(--line);cursor:pointer}#pd .th img[aria-current]{border-color:var(--or)}
#pd h2{font-size:clamp(22px,2.6vw,30px)}#pd table{width:100%;border-collapse:collapse;font-size:15px}#pd td,#pd th{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
#pd th{color:var(--soft);font-weight:500;width:42%}#pd h3{margin:18px 0 8px}#pd .pr{color:var(--or2);font:800 22px Montserrat,sans-serif;margin:10px 0}
#pd .rel{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}#pd .rel a{display:block;border:1px solid var(--line);border-radius:8px;padding:10px;text-decoration:none;font-size:14px}
#pd .rel a:hover{border-color:var(--or)}#pd .ttl{display:flex;gap:12px;align-items:flex-start}#pd .ttl h2{flex:1}#pd .fav{position:static;flex:none;width:44px;height:44px}
#pd .pr small{font:400 14px Inter,sans-serif;color:var(--soft)}#pd .pick-up{display:block;margin:12px 0 0;padding:10px 14px;border-radius:12px;background:#e3f1e7;color:#1d6b38;font-size:14px}#pd .pick-up a{color:inherit}#pd .upg{margin:12px 0 0;padding:10px 14px;border-radius:12px;background:var(--orsoft);border:1px solid var(--orline);color:#7a3d08;font-size:15px}@media(max-width:760px){#pd .in{grid-template-columns:minmax(0,1fr)}}`;
  document.head.append(css);
  document.body.insertAdjacentHTML('beforeend', '<dialog id="pd" aria-labelledby="pdT"><button class="x" type="button" aria-label="Zavřít">✕</button><div id="pdB"></div></dialog>');
  const d = $('pd');
  d.querySelector('.x').onclick = () => d.close();
  d.addEventListener('click', e => {
    if (e.target === d) d.close();
    const f = e.target.closest('[data-fav]'); if (f) { prepniOblibeny(f.dataset.fav); return; }
    if (e.target.closest('[data-close]')) { d.close(); return; }
    const a = e.target.closest('[data-det]'); if (a) { e.preventDefault(); detail(a.dataset.det); } });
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
    ...(p.parametry || []).filter(x => x.nazev !== VYL).map(x => [x.nazev, x.hodnota])
  ].filter(r => r[1]);
  const bezFoto = !p.maFoto && !p.video;
  B.innerHTML = `<div class="in"${bezFoto ? ' style="grid-template-columns:minmax(0,1fr)"' : ''}>
    <div${bezFoto ? ' hidden' : ''}><img class="hl" id="pdHl" alt="${esc(p.nazev)}" ${p.maFoto ? '' : 'hidden'}><div class="th" id="pdTh"></div>
      ${p.video ? `<p><a href="${esc(p.video)}" target="_blank" rel="noopener">Video k produktu</a></p>` : ''}</div>
    <div>
      <p class="muted" style="margin:0 0 6px">${esc(p.skupina || '')}${(p.stitky || []).map(s => ` · <b style="color:var(--or2)">${esc(s)}</b>`).join('')}</p>
      <div class="ttl"><h2 id="pdT">${esc(p.nazev)}</h2>${srdce(p.id)}</div>
      ${cenaHtml(p, true)}
      <p style="margin:0">${sklad(p)}</p>
      <div id="pdSez"></div>
      <p class="pick-up"><b>Osobní odběr zdarma</b> v Novém Veselí, Po–Pá 7–15 h. <a href="#odber" data-close>Proč se vyplatí</a></p>
      ${vylepseni(p) ? `<p class="upg"><b>Vylepšeno oproti originálu:</b> ${esc(vylepseni(p))}</p>` : ''}
      ${p.popis ? `<p>${esc(vylepseni(p) ? p.popis.replace(' Oproti originálu: ' + vylepseni(p) + '.', '') : p.popis).replace(/\n/g, '<br>')}</p>` : ''}
      ${(p.stroje || []).length ? `<h3>Pasuje na stroje</h3><p style="margin:0">${(p.stroje || []).map(s => esc(typeof s === 'string' ? s : [s.znacka, s.typ].filter(Boolean).join(' '))).join('<br>')}</p>` : ''}
      <h3>Technické údaje</h3><table>${radky.map(r => `<tr><th>${esc(r[0])}</th><td>${r[2] ? r[1] : esc(r[1])}</td></tr>`).join('')}</table>
    </div></div>
    <div style="padding:0 clamp(16px,3vw,28px) clamp(16px,3vw,28px)">
      ${(p.srouby || []).length ? `<h3>Vhodné šrouby a spojovací materiál</h3><div class="rel">${p.srouby.map(s => { const x = produkty.find(q => q.id === s.productId); return x ? `<a href="#produkt=${encodeURIComponent(x.id)}" data-det="${esc(x.id)}">${s.pocet ? `<b>${esc(s.pocet)}×</b> ` : ''}${esc(x.nazev)}<br><small class="muted">${esc(x.kod)}</small></a>` : `<a>${s.pocet ? `<b>${esc(s.pocet)}×</b> ` : ''}${esc(s.text || '')}</a>`; }).join('')}</div>` : ''}
      ${(p.alternativy || []).length ? `<h3>Alternativní díly</h3><div class="rel">${p.alternativy.map(odkaz).join('')}</div>` : ''}
      ${(p.souvisejici || []).length ? `<h3>Související zboží</h3><div class="rel">${p.souvisejici.map(odkaz).join('')}</div>` : ''}
    </div>`;
  panelDoSeznamu($('pdSez'), auth.currentUser, p);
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
