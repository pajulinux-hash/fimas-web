// Administrace produktů agrifim.cz – karta produktu, cenotvorba, import a export Excelu
//
// products/{id}            veřejný katalog BEZ cen a bez nákupní ceny
// productAdmin/{id}        jen admin: nákupní cena, přirážky, ceny A–E a koncová, povolené kategorie, dodavatel, skladem (počet kusů)
//                          zákazník vidí jen products.naSklade (ano/ne), počet kusů ne
// priceLists/{A..E|public} zveřejněné ceny = jen pokud má produkt zobrazitCenu a kategorie je povolená
// productImages/{id}       hlavní fotka (pro katalog); productImages/{id}/fotky/{n} galerie
// adminSettings/cenotvorba výchozí přirážky kategorií a zaokrouhlení
import {
  db, esc, kc, chyba, KATEGORIE, SKUPINY, ZNACKY, idZKodu, nazevKat, NAZVY_KATEGORII,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp, writeBatch, addDoc, deleteField
} from './fb.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const CENIKY = [...KATEGORIE, 'public'];
const JEDNOTKY = ['ks', 'pár', 'sada', 'bal', 'kg', 'm'];
const STITKY = ['novinka', 'akce', 'výprodej', 'doporučujeme'];
const MAX_FOTEK = 8;
const VYCHOZI = { prirazky: { A: 25, B: 30, C: 35, D: 40, E: 45, public: 60 }, zaokrouhleni: 1 };
const NAZEV_CEN = k => k === 'public' ? nazevKat(k) : 'Kategorie ' + nazevKat(k);

let root, produkty = [], adm = {}, nast = VYCHOZI, vybrany = null, novy = false, karta = null;
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { el.className = 'msg ' + typ; el.textContent = t; };
const cislo = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const anoNe = v => v === true || /^(1|ano|a|true|yes|y|x)$/i.test(String(v ?? '').trim());
const oemText = o => (o || []).map(x => typeof x === 'string' ? x : [x.vyrobce, x.cislo].filter(Boolean).join(' ')).join(', ');
const zaokr = n => n == null ? null : Math.round(n / (nast.zaokrouhleni || 1)) * (nast.zaokrouhleni || 1);
// "Horsch: 123; Lemken: 456" <-> [{a:'Horsch', b:'123'}]
const parujText = (v, ka, kb) => String(v ?? '').split(/[;\n]+/).map(x => x.trim()).filter(Boolean).map(x => { const i = x.indexOf(':'); return i < 0 ? { [ka]: '', [kb]: x } : { [ka]: x.slice(0, i).trim(), [kb]: x.slice(i + 1).trim() }; });
const parujNaText = (l, ka, kb) => (l || []).map(x => typeof x === 'string' ? x : (x[ka] ? x[ka] + ': ' : '') + (x[kb] ?? '')).join('; ');

// ---------- start ----------
export function initProdukty(el) {
  root = el;
  root.innerHTML = `
    <div class="row" style="margin-bottom:14px">
      <div><label for="pSk" class="sr">Skupina</label><select id="pSk"><option value="">Všechny skupiny</option>${SKUPINY.map(s => `<option>${esc(s)}</option>`).join('')}</select></div>
      <div style="flex:1;min-width:200px"><label for="pQ" class="sr">Hledat</label><input id="pQ" type="search" placeholder="Hledat kód, název, originální číslo, stroj, skladové číslo"></div>
      <button class="btn" type="button" id="pNovy">Nový produkt</button>
      <button class="btn ghost" type="button" id="pImp">Import z Excelu</button>
      <button class="btn ghost" type="button" id="pExp">Export do Excelu</button>
      <button class="btn ghost" type="button" id="pNast">Cenotvorba</button>
    </div>
    <div class="card stack" id="pNastBox" hidden></div>
    <div class="card stack" id="pImpBox" hidden></div>
    <div class="card scroll" style="margin-top:14px">
      <table>
        <thead><tr><th>Kód</th><th>Název</th><th>Skupina</th><th class="r">Nákup</th><th class="r">VIP</th><th>Cena</th><th>Stav</th></tr></thead>
        <tbody id="pTab"></tbody>
      </table>
      <p class="muted" id="pPrazdne" hidden>Zatím žádné produkty. Založte první, nebo je nahrajte z Excelu.</p>
    </div>
    <div class="card stack" id="pDet" style="margin-top:20px" hidden></div>`;
  $('#pSk').addEventListener('change', tabulka);
  $('#pQ').addEventListener('input', tabulka);
  $('#pNovy').addEventListener('click', () => { vybrany = null; novy = true; tabulka(); formular({}, {}); });
  $('#pImp').addEventListener('click', importBox);
  $('#pExp').addEventListener('click', exportXlsx);
  $('#pNast').addEventListener('click', nastaveni);
  $('#pTab').addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) otevri(tr.dataset.id); });
  $('#pTab').addEventListener('keydown', e => { const tr = e.target.closest('tr'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); otevri(tr.dataset.id); } });
  nacti();
}

async function nacti() {
  try {
    const [p, a, n] = await Promise.all([getDocs(collection(db, 'products')), getDocs(collection(db, 'productAdmin')), getDoc(doc(db, 'adminSettings', 'cenotvorba'))]);
    produkty = p.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => String(x.kod).localeCompare(String(y.kod), 'cs', { numeric: true }));
    adm = Object.fromEntries(a.docs.map(d => [d.id, d.data()]));
    if (n.exists()) nast = { ...VYCHOZI, ...n.data(), prirazky: { ...VYCHOZI.prirazky, ...(n.data().prirazky || {}) } };
    // starší produkty: ceny byly jen v priceLists
    if (produkty.some(p => !adm[p.id])) {
      const c = await Promise.all(CENIKY.map(k => getDoc(doc(db, 'priceLists', k))));
      const pl = Object.fromEntries(CENIKY.map((k, i) => [k, c[i].data()?.prices || {}]));
      for (const p of produkty) if (!adm[p.id]) adm[p.id] = { ceny: Object.fromEntries(CENIKY.map(k => [k, pl[k][p.id] ?? null])), povolene: [...KATEGORIE] };
    }
  } catch (err) { $('#pDet').hidden = false; $('#pDet').innerHTML = `<p class="msg err">${esc(chyba(err))}</p>`; return; }
  tabulka();
}

function tabulka() {
  const sk = $('#pSk').value, q = $('#pQ').value.trim().toLowerCase();
  const rows = produkty.filter(p => (!sk || p.skupina === sk) && (!q || [p.kod, p.nazev, oemText(p.oem), parujNaText(p.stroje, 'znacka', 'typ'), p.skladoveCislo, p.ean].join(' ').toLowerCase().includes(q)));
  $('#pPrazdne').hidden = rows.length > 0;
  $('#pTab').innerHTML = rows.map(p => { const a = adm[p.id] || {}; return `<tr data-id="${esc(p.id)}" tabindex="0" aria-selected="${p.id === vybrany}">
    <td><b>${esc(p.kod)}</b>${p.skladoveCislo ? `<br><small class="muted">FIMAS ${esc(p.skladoveCislo)}</small>` : ''}</td><td>${esc(p.nazev)}<br><small class="muted">${esc(oemText(p.oem))}</small></td><td>${esc(p.skupina || '')}</td>
    <td class="r" style="white-space:nowrap">${a.nakupniCena != null ? kc(a.nakupniCena) : '<span class="muted">–</span>'}</td>
    <td class="r" style="white-space:nowrap">${a.ceny?.A != null ? kc(a.ceny.A) : '<span class="muted">–</span>'}</td>
    <td>${p.zobrazitCenu === false ? '<span class="badge no">skrytá</span>' : '<span class="badge ok">zobrazená</span>'}</td>
    <td>${p.aktivni ? '<span class="badge ok">na webu</span>' : '<span class="badge no">skrytý</span>'}</td></tr>`; }).join('');
}

function otevri(id) { vybrany = id; novy = false; tabulka(); formular(produkty.find(p => p.id === id), adm[id] || {}); }

// ---------- Cenotvorba: výchozí přirážky ----------
function nastaveni() {
  const box = $('#pNastBox'); box.hidden = !box.hidden; if (box.hidden) return;
  box.innerHTML = `<h2>Cenotvorba – výchozí přirážky k nákupní ceně</h2>
    <p class="muted" style="margin:0">Prodejní cena = nákupní cena × (1 + přirážka). V kartě produktu jde přirážku i výslednou cenu změnit ručně.</p>
    <div class="grid2" style="grid-template-columns:repeat(7,minmax(0,1fr))">
      ${CENIKY.map(k => `<div><label for="sp_${k}">${NAZEV_CEN(k)} (%)</label><input id="sp_${k}" type="number" step="0.1" value="${esc(nast.prirazky[k])}"></div>`).join('')}
      <div><label for="sZa">Zaokrouhlit na Kč</label><select id="sZa">${[0.01, 1, 5, 10].map(z => `<option value="${z}"${z == nast.zaokrouhleni ? ' selected' : ''}>${z === 0.01 ? 'haléře' : z}</option>`).join('')}</select></div>
    </div>
    <div class="msg" role="status" id="sMsg"></div>
    <div class="row"><button class="btn" type="button" id="sUloz">Uložit přirážky</button>
      <button class="btn ghost" type="button" id="sPrepocet">Přepočítat ceny všech produktů s nákupní cenou</button></div>`;
  const nacist = () => ({ prirazky: Object.fromEntries(CENIKY.map(k => [k, cislo(box.querySelector('#sp_' + k).value) ?? 0])), zaokrouhleni: Number(box.querySelector('#sZa').value) });
  box.querySelector('#sUloz').onclick = async () => {
    try { nast = nacist(); await setDoc(doc(db, 'adminSettings', 'cenotvorba'), { ...nast, updatedAt: serverTimestamp() }); zprava(box.querySelector('#sMsg'), 'Uloženo.', 'ok'); }
    catch (err) { zprava(box.querySelector('#sMsg'), chyba(err), 'err'); }
  };
  box.querySelector('#sPrepocet').onclick = async e => {
    nast = nacist();
    const cil = produkty.filter(p => adm[p.id]?.nakupniCena != null);
    if (!cil.length) return zprava(box.querySelector('#sMsg'), 'Žádný produkt nemá nákupní cenu.', 'err');
    if (!confirm(`Přepočítat ceny ${cil.length} produktů podle přirážek? Ruční přirážky v kartách produktů zůstanou zachované, ručně zadané ceny se přepíšou.`)) return;
    e.target.disabled = true;
    try {
      await setDoc(doc(db, 'adminSettings', 'cenotvorba'), { ...nast, updatedAt: serverTimestamp() });
      for (const p of cil) { const a = adm[p.id]; a.ceny = Object.fromEntries(CENIKY.map(k => [k, cenaZNakupu(a.nakupniCena, k, a.prirazky?.[k])])); }
      await zapsatCeny(cil.map(p => p.id));
      addDoc(collection(db, 'priceHistory'), { zdroj: 'přepočet přirážek', produktu: cil.length, prirazky: nast.prirazky, at: serverTimestamp() }).catch(() => {});
      zprava(box.querySelector('#sMsg'), `Přepočítáno ${cil.length} produktů.`, 'ok'); tabulka();
    } catch (err) { zprava(box.querySelector('#sMsg'), chyba(err), 'err'); }
    e.target.disabled = false;
  };
}
function cenaZNakupu(nakup, k, vlastni) { return nakup == null ? null : zaokr(nakup * (1 + (vlastni ?? nast.prirazky[k] ?? 0) / 100)); }

// zveřejněné ceníky podle productAdmin + products.zobrazitCenu
async function zapsatCeny(ids) {
  const zm = Object.fromEntries(CENIKY.map(k => [k, {}]));
  for (const id of ids) {
    const p = produkty.find(x => x.id === id), a = adm[id] || {};
    const pov = a.povolene || KATEGORIE;
    for (const k of CENIKY) {
      const v = a.ceny?.[k] ?? null;
      zm[k][id] = p && p.zobrazitCenu !== false && (k === 'public' ? a.zobrazitKoncovou : pov.includes(k)) ? v : null;
    }
  }
  const chunks = [];
  for (let i = 0; i < ids.length; i += 400) chunks.push(ids.slice(i, i + 400));
  for (const ch of chunks) {
    const b = writeBatch(db);
    for (const id of ch) b.set(doc(db, 'productAdmin', id), { ...adm[id], updatedAt: serverTimestamp() }, { merge: true });
    await b.commit();
  }
  const b = writeBatch(db);
  for (const k of CENIKY) b.set(doc(db, 'priceLists', k), { prices: zm[k], updatedAt: serverTimestamp() }, { merge: true });
  await b.commit();
}

// ---------- Karta produktu ----------
function radkyPar(id, l, ka, kb, pa, pb, volby) {
  const r = (x = {}) => `<div class="row pair" style="flex-wrap:nowrap">
    ${volby ? `<input list="${id}L" value="${esc(x[ka] || '')}" placeholder="${pa}" style="flex:1" aria-label="${pa}">` : `<input value="${esc(x[ka] || '')}" placeholder="${pa}" style="flex:1" aria-label="${pa}">`}
    <input value="${esc(x[kb] ?? '')}" placeholder="${pb}" style="flex:1.4" aria-label="${pb}"><button class="btn ghost small" type="button" data-x aria-label="Odebrat řádek">✕</button></div>`;
  return `<div class="stack" id="${id}" style="--gap:8px">${(l?.length ? l : [{}]).map(x => r(typeof x === 'string' ? { [kb]: x } : x)).join('')}</div>
    ${volby ? `<datalist id="${id}L">${volby.map(v => `<option value="${esc(v)}">`).join('')}</datalist>` : ''}
    <button class="btn ghost small" type="button" data-add="${id}" style="margin-top:8px">+ Přidat řádek</button>
    <template id="${id}T">${r()}</template>`;
}
const ctiPary = (id, ka, kb) => [...root.querySelectorAll(`#${id} .pair`)].map(r => { const i = r.querySelectorAll('input'); return { [ka]: i[0].value.trim(), [kb]: i[1].value.trim() }; }).filter(x => x[ka] || x[kb]);

function vyberProduktu(id, list, sPoctem) {
  const r = (x = {}) => { const p = produkty.find(q => q.id === x.productId); return `<div class="row pick" data-id="${esc(x.productId || '')}" style="flex-wrap:nowrap">
    <input list="prodList" value="${p ? esc(p.kod + ' – ' + p.nazev) : esc(x.text || '')}" placeholder="Kód nebo název produktu" style="flex:1" aria-label="Produkt">
    ${sPoctem ? `<input type="number" min="1" step="1" value="${esc(x.pocet ?? '')}" placeholder="ks" style="width:90px" aria-label="Počet kusů (nepovinné)">` : ''}
    <button class="btn ghost small" type="button" data-x aria-label="Odebrat">✕</button></div>`; };
  return `<div class="stack" id="${id}">${(list || []).map(x => r(typeof x === 'string' ? { productId: x } : x)).join('')}</div>
    <button class="btn ghost small" type="button" data-add="${id}" style="margin-top:8px">+ Přidat</button><template id="${id}T">${r()}</template>`;
}
const ctiVyber = (id, sPoctem) => [...root.querySelectorAll(`#${id} .pick`)].map(r => {
  const i = r.querySelectorAll('input'), v = i[0].value.trim(), kod = v.split(' – ')[0];
  const p = produkty.find(q => q.kod === kod) || produkty.find(q => q.kod.toLowerCase() === v.toLowerCase());
  if (!v) return null;
  return sPoctem ? { productId: p?.id || null, text: p ? '' : v, pocet: Number(i[1].value) || null } : (p?.id || null);
}).filter(Boolean);

function formular(p, a) {
  const det = $('#pDet'); det.hidden = false;
  karta = { fotky: [], smazat: [] };
  const pov = a.povolene || KATEGORIE;
  det.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>${novy ? 'Nový produkt' : esc(p.kod + ' – ' + p.nazev)}</h2><button class="btn ghost small" type="button" id="fZav">Zavřít</button></div>
    <form class="stack" id="pForm" novalidate>
      <datalist id="prodList">${produkty.filter(x => x.id !== p.id).map(x => `<option value="${esc(x.kod)} – ${esc(x.nazev)}">`).join('')}</datalist>
      <div class="split">
        <div class="stack">
          <h3>Základní údaje</h3>
          <div class="grid2">
            <div><label for="fKod">Kód produktu AGRIFIM</label><input id="fKod" value="${esc(p.kod || '')}" ${novy ? '' : 'readonly'} required></div>
            <div><label for="fSkl">Skladové číslo FIMAS</label><input id="fSkl" value="${esc(p.skladoveCislo || '')}"></div>
            <div class="full"><label for="fNaz">Název</label><input id="fNaz" value="${esc(p.nazev || '')}" required></div>
            <div><label for="fSk">Skupina</label><select id="fSk">${SKUPINY.map(s => `<option${s === p.skupina ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
            <div><label for="fEan">EAN / čárový kód <small>(nepovinné)</small></label><input id="fEan" inputmode="numeric" value="${esc(p.ean || '')}"></div>
            <div class="full"><label for="fPop">Popis</label><textarea id="fPop">${esc(p.popis || '')}</textarea></div>
          </div>
          <h3>Originální čísla dílu</h3>
          ${radkyPar('fOem', p.oem, 'vyrobce', 'cislo', 'Výrobce (např. Horsch)', 'Originální číslo', ZNACKY)}
          <h3>Pasuje na stroje</h3>
          ${radkyPar('fStr', p.stroje, 'znacka', 'typ', 'Značka', 'Typ stroje (např. Terrano FX, Juwel 8)', ZNACKY)}
          <h3>Technické údaje</h3>
          <div class="grid2" style="grid-template-columns:repeat(3,minmax(0,1fr))">
            <div><label for="fJed">Jednotka</label><select id="fJed">${JEDNOTKY.map(j => `<option${j === (p.jednotka || 'ks') ? ' selected' : ''}>${j}</option>`).join('')}</select></div>
            <div><label for="fBal">Balení <small>(ks v balení)</small></label><input id="fBal" type="number" min="1" step="1" value="${esc(p.baleni ?? 1)}"></div>
            <div><label for="fMin">Min. odběr</label><input id="fMin" type="number" min="1" step="1" value="${esc(p.minOdber ?? 1)}"></div>
            <div><label for="fVah">Váha (kg/j.)</label><input id="fVah" type="number" min="0" step="0.001" value="${esc(p.vaha ?? '')}"></div>
            <div style="grid-column:span 2"><label for="fMat">Materiál / tvrdost</label><input id="fMat" value="${esc(p.material || '')}" placeholder="např. bórová ocel, 50 HRC, návar karbidu"></div>
          </div>
          <label>Rozměry a další parametry</label>
          ${radkyPar('fPar', p.parametry, 'nazev', 'hodnota', 'Parametr (např. Šířka)', 'Hodnota (např. 80 mm)', ['Šířka', 'Délka', 'Tloušťka', 'Rozteč otvorů', 'Průměr otvoru', 'Průměr disku', 'Úhel'])}
          <h3>Vhodné šrouby a spojovací materiál</h3>
          ${vyberProduktu('fSro', p.srouby, true)}
          <h3>Související zboží</h3>
          ${vyberProduktu('fSou', p.souvisejici, false)}
          <h3>Alternativní / záměnné díly</h3>
          ${vyberProduktu('fAlt', p.alternativy, false)}
        </div>

        <div class="stack">
          <h3>Obrázky <small class="muted">(max. ${MAX_FOTEK}, první je hlavní)</small></h3>
          <div class="row" id="fFotky" style="gap:8px"></div>
          <div><label for="fFoto" class="btn ghost small" style="margin:0">Přidat obrázky…</label><input id="fFoto" type="file" accept="image/*" multiple class="sr">
            <p class="muted" style="margin:6px 0 0;font-size:13px">Zmenší se automaticky. Kliknutím na obrázek ho nastavíte jako hlavní.</p></div>
          <div><label for="fVid">Video <small>(odkaz YouTube, nepovinné)</small></label><input id="fVid" type="url" value="${esc(p.video || '')}"></div>

          <h3>Sklad</h3>
          <div class="grid2">
            <div><label for="fSkz">Skladová zásoba <small>(interní, zákazník vidí jen „Skladem“)</small></label><input id="fSkz" type="number" min="0" step="1" value="${esc(a.skladem ?? p.skladem ?? '')}" placeholder="prázdné = neuvádět"></div>
            <div><label for="fDod">Dodací lhůta</label><input id="fDod" value="${esc(p.dodaciLhuta || '')}" placeholder="např. do 3 dnů"></div>
          </div>

          <h3>Nákupní cena a cenotvorba</h3>
          <div class="grid2">
            <div><label for="fNak">Nákupní cena bez DPH</label><input id="fNak" type="number" min="0" step="0.01" value="${esc(a.nakupniCena ?? '')}"></div>
            <div><label for="fDvt">Dodavatel <small>(interní)</small></label><input id="fDvt" value="${esc(a.dodavatel || '')}"></div>
          </div>
          <div class="scroll"><table><thead><tr><th>Kat.</th><th>Přirážka %</th><th class="r">Cena bez DPH</th><th class="r">Marže</th><th>Vidí</th></tr></thead><tbody>
            ${CENIKY.map(k => `<tr style="cursor:default"><td style="white-space:nowrap"><b>${esc(nazevKat(k))}</b></td>
              <td><input id="fPr_${k}" type="number" step="0.1" value="${esc(a.prirazky?.[k] ?? '')}" placeholder="${esc(nast.prirazky[k])}" style="width:80px;min-height:38px" aria-label="Přirážka ${NAZEV_CEN(k)}"></td>
              <td class="r"><input id="fC_${k}" type="number" min="0" step="0.01" value="${esc(a.ceny?.[k] ?? '')}" style="width:110px;min-height:38px" aria-label="Cena ${NAZEV_CEN(k)}"></td>
              <td class="r muted" id="fM_${k}" style="white-space:nowrap"></td>
              <td>${k === 'public' ? `<input type="checkbox" id="fPov_public"${a.zobrazitKoncovou ? ' checked' : ''} aria-label="Zobrazit koncovou cenu veřejně" style="width:20px;min-height:20px">` : `<input type="checkbox" id="fPov_${k}"${pov.includes(k) ? ' checked' : ''} aria-label="Kategorie ${esc(nazevKat(k))} vidí cenu" style="width:20px;min-height:20px">`}</td></tr>`).join('')}
          </tbody></table></div>
          <div class="row"><button class="btn ghost small" type="button" id="fPrep">Přepočítat z nákupní ceny</button></div>
          <label class="check"><input type="checkbox" id="fZob"${p.zobrazitCenu !== false ? ' checked' : ''}><span>Zobrazovat cenu zákazníkům <small class="muted">(vypnuto = „Cena na dotaz“ pro všechny)</small></span></label>
          <p class="muted" style="margin:0;font-size:13px">Sloupec „Vidí“: které cenové kategorie cenu uvidí. Cena pro koncového zákazníka se zatím veřejně nezobrazuje, dokud ji nezapneme pro celý web.</p>

          <h3>Zobrazení</h3>
          <div class="row">${STITKY.map(s => `<label class="check" style="margin:0"><input type="checkbox" name="stitek" value="${esc(s)}"${(p.stitky || []).includes(s) ? ' checked' : ''}><span>${esc(s)}</span></label>`).join('')}</div>
          <label class="check"><input type="checkbox" id="fAkt"${p.aktivni ?? true ? ' checked' : ''}><span>Produkt je na webu (aktivní)</span></label>
          <div><label for="fInt">Interní poznámka <small>(zákazník nevidí)</small></label><textarea id="fInt">${esc(a.poznamka || '')}</textarea></div>
        </div>
      </div>
      <div class="msg" role="status" id="fMsg"></div>
      <div class="row"><button class="btn" type="submit">Uložit produkt</button>${novy ? '' : '<button class="btn ghost" type="button" id="fKop">Kopírovat jako nový</button><button class="btn ghost" type="button" id="fDel">Smazat</button>'}</div>
    </form>`;

  det.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const t = det.querySelector('#' + b.dataset.add + 'T'); det.querySelector('#' + b.dataset.add).insertAdjacentHTML('beforeend', t.innerHTML); });
  det.addEventListener('click', e => { if (e.target.matches('[data-x]')) e.target.closest('.pair,.pick').remove(); });
  $('#fZav').onclick = () => { det.hidden = true; vybrany = null; tabulka(); };

  // marže a přepočet
  const marze = () => {
    const n = cislo($('#fNak').value);
    for (const k of CENIKY) { const c = cislo($('#fC_' + k).value); $('#fM_' + k).textContent = n && c ? `${kc(c - n)} (${Math.round((c - n) / c * 100)} %)` : ''; }
  };
  const prepocet = (jenPrazdne) => {
    const n = cislo($('#fNak').value); if (n == null) return;
    for (const k of CENIKY) { const inp = $('#fC_' + k); if (!jenPrazdne || inp.value === '') inp.value = cenaZNakupu(n, k, cislo($('#fPr_' + k).value)) ?? ''; }
    marze();
  };
  $('#fPrep').onclick = () => prepocet(false);
  $('#fNak').addEventListener('change', () => prepocet(true));
  CENIKY.forEach(k => { $('#fPr_' + k).addEventListener('change', () => { const n = cislo($('#fNak').value); if (n != null) $('#fC_' + k).value = cenaZNakupu(n, k, cislo($('#fPr_' + k).value)); marze(); }); $('#fC_' + k).addEventListener('input', marze); });
  marze();

  // fotky
  const kresliFotky = () => {
    $('#fFotky').innerHTML = karta.fotky.map((f, i) => `<div style="position:relative"><img src="${f.data}" alt="Obrázek ${i + 1}" data-hl="${i}" style="width:96px;height:80px;object-fit:contain;background:#fff;border-radius:6px;border:2px solid ${i === 0 ? 'var(--or)' : 'var(--line)'};cursor:pointer">
      <button type="button" class="btn ghost small" data-del="${i}" aria-label="Smazat obrázek ${i + 1}" style="position:absolute;top:2px;right:2px;min-height:24px;padding:0 6px;background:var(--bg)">✕</button></div>`).join('') || '<span class="muted">Zatím bez obrázků.</span>';
    $('#fFotky').querySelectorAll('[data-hl]').forEach(im => im.onclick = () => { const [f] = karta.fotky.splice(im.dataset.hl, 1); karta.fotky.unshift(f); karta.zmena = true; kresliFotky(); });
    $('#fFotky').querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const [f] = karta.fotky.splice(b.dataset.del, 1); if (f.id) karta.smazat.push(f.id); karta.zmena = true; kresliFotky(); });
  };
  kresliFotky();
  if (!novy) getDocs(collection(db, 'productImages', p.id, 'fotky')).then(s => {
    karta.fotky = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => (x.poradi ?? 0) - (y.poradi ?? 0));
    if (!karta.fotky.length) getDoc(doc(db, 'productImages', p.id)).then(h => { if (h.exists()) { karta.fotky = [{ data: h.data().data, nova: true }]; kresliFotky(); } });
    kresliFotky();
  }).catch(() => {});
  $('#fFoto').addEventListener('change', async e => {
    for (const f of [...e.target.files]) {
      if (karta.fotky.length >= MAX_FOTEK) { zprava($('#fMsg'), `Maximálně ${MAX_FOTEK} obrázků.`, 'err'); break; }
      try { karta.fotky.push({ data: await zmensi(f, 1000), nova: true }); karta.zmena = true; } catch { zprava($('#fMsg'), `Obrázek ${f.name} se nepodařilo načíst.`, 'err'); }
    }
    e.target.value = ''; kresliFotky();
  });

  $('#pForm').addEventListener('submit', e => ulozit(e, p));
  $('#fDel')?.addEventListener('click', () => smazat(p));
  $('#fKop')?.addEventListener('click', () => { novy = true; vybrany = null; const kopie = { ...p, kod: '', nazev: p.nazev + ' (kopie)' }; delete kopie.id; formular(kopie, { ...a }); });
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function zmensi(file, max) {
  return new Promise((ok, fail) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let q = 0.85, out = c.toDataURL('image/webp', q);
      while (out.length > 600000 && q > 0.4) { q -= 0.15; out = c.toDataURL('image/webp', q); }
      ok(out);
    };
    img.onerror = fail; img.src = url;
  });
}
// náhled pro katalog (menší, aby se seznam načítal rychle)
function nahled(dataUrl) {
  return new Promise(ok => { const img = new Image(); img.onload = () => { const s = Math.min(1, 480 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); ok(c.toDataURL('image/webp', 0.8)); }; img.src = dataUrl; });
}

async function ulozit(e, p) {
  e.preventDefault();
  const m = $('#fMsg'), kod = $('#fKod').value.trim(), nazev = $('#fNaz').value.trim();
  if (!kod) return zprava(m, 'Vyplňte kód produktu.', 'err');
  if (!nazev) return zprava(m, 'Vyplňte název.', 'err');
  const id = novy ? idZKodu(kod) : p.id;
  if (novy && produkty.some(x => x.id === id)) return zprava(m, 'Produkt s tímto kódem už existuje.', 'err');
  const stroje = ctiPary('fStr', 'znacka', 'typ');
  const data = {
    kod, nazev, skupina: $('#fSk').value, skladoveCislo: $('#fSkl').value.trim(), ean: $('#fEan').value.trim(), popis: $('#fPop').value.trim(),
    oem: ctiPary('fOem', 'vyrobce', 'cislo'), stroje, znacky: [...new Set(stroje.map(s => s.znacka).filter(Boolean))],
    jednotka: $('#fJed').value, baleni: Number($('#fBal').value) || 1, minOdber: Number($('#fMin').value) || 1, vaha: cislo($('#fVah').value), material: $('#fMat').value.trim(),
    parametry: ctiPary('fPar', 'nazev', 'hodnota'), srouby: ctiVyber('fSro', true), souvisejici: ctiVyber('fSou', false), alternativy: ctiVyber('fAlt', false),
    video: $('#fVid').value.trim(), naSklade: cislo($('#fSkz').value) == null ? null : cislo($('#fSkz').value) > 0, skladem: deleteField(), dodaciLhuta: $('#fDod').value.trim(),
    stitky: [...root.querySelectorAll('input[name=stitek]:checked')].map(x => x.value),
    zobrazitCenu: $('#fZob').checked, aktivni: $('#fAkt').checked, pocetFotek: karta.fotky.length, maFoto: karta.fotky.length > 0, updatedAt: serverTimestamp()
  };
  data.oemText = oemText(data.oem);
  if (novy) data.createdAt = serverTimestamp();
  const pred = adm[id]?.ceny || {};
  const a = {
    nakupniCena: cislo($('#fNak').value), dodavatel: $('#fDvt').value.trim(), skladem: cislo($('#fSkz').value), poznamka: $('#fInt').value.trim(),
    prirazky: Object.fromEntries(CENIKY.map(k => [k, cislo($('#fPr_' + k).value)])),
    ceny: Object.fromEntries(CENIKY.map(k => [k, cislo($('#fC_' + k).value)])),
    povolene: KATEGORIE.filter(k => $('#fPov_' + k).checked), zobrazitKoncovou: $('#fPov_public').checked
  };
  e.submitter.disabled = true;
  try {
    await setDoc(doc(db, 'products', id), data, { merge: true });
    const i = produkty.findIndex(x => x.id === id), nov = { ...(produkty[i] || {}), id, ...data }; delete nov.skladem;
    if (i >= 0) produkty[i] = nov; else produkty.push(nov);
    adm[id] = a;
    await zapsatCeny([id]);
    if (karta.zmena) {
      const b = writeBatch(db);
      for (const fid of karta.smazat) b.delete(doc(db, 'productImages', id, 'fotky', fid));
      karta.fotky.forEach((f, n) => { const ref = f.id ? doc(db, 'productImages', id, 'fotky', f.id) : doc(collection(db, 'productImages', id, 'fotky')); f.id = ref.id; b.set(ref, f.nova ? { data: f.data, poradi: n } : { poradi: n }, { merge: true }); f.nova = false; });
      if (karta.fotky.length) b.set(doc(db, 'productImages', id), { data: await nahled(karta.fotky[0].data), updatedAt: serverTimestamp() });
      else b.delete(doc(db, 'productImages', id));
      await b.commit(); karta.zmena = false; karta.smazat = [];
    }
    const zm = CENIKY.filter(k => (pred[k] ?? null) !== (a.ceny[k] ?? null));
    if (zm.length) addDoc(collection(db, 'priceHistory'), { productId: id, kod, zdroj: 'karta produktu', nakupniCena: a.nakupniCena, zmeny: Object.fromEntries(zm.map(k => [k, { pred: pred[k] ?? null, po: a.ceny[k] }])), at: serverTimestamp() }).catch(() => {});
    vybrany = id; novy = false; tabulka();
    zprava(m, 'Uloženo.', 'ok');
    $('#fKod').readOnly = true; det_titulek(nov);
  } catch (err) { zprava(m, chyba(err), 'err'); }
  e.submitter.disabled = false;
}
const det_titulek = p => { const h = $('#pDet h2'); if (h) h.textContent = p.kod + ' – ' + p.nazev; };

async function smazat(p) {
  if (!confirm(`Opravdu smazat produkt ${p.kod} – ${p.nazev}? Smažou se i jeho obrázky a ceny.`)) return;
  try {
    const f = await getDocs(collection(db, 'productImages', p.id, 'fotky'));
    const b = writeBatch(db);
    f.docs.forEach(d => b.delete(d.ref));
    b.delete(doc(db, 'products', p.id)); b.delete(doc(db, 'productImages', p.id)); b.delete(doc(db, 'productAdmin', p.id));
    for (const k of CENIKY) b.set(doc(db, 'priceLists', k), { prices: { [p.id]: null }, updatedAt: serverTimestamp() }, { merge: true });
    await b.commit();
    produkty = produkty.filter(x => x.id !== p.id); delete adm[p.id]; vybrany = null; tabulka();
    $('#pDet').innerHTML = '<p class="msg ok">Produkt smazán.</p>';
  } catch (err) { zprava($('#fMsg'), chyba(err), 'err'); }
}

// ---------- Excel ----------
const SLOUPCE = ['kod', 'nazev', 'skupina', 'skladove_cislo_fimas', 'ean', 'popis', 'originalni_cisla', 'stroje', 'jednotka', 'baleni_ks', 'min_odber', 'vaha_kg', 'material', 'parametry',
  'srouby', 'souvisejici', 'alternativy', 'skladem', 'dodaci_lhuta', 'stitky', 'aktivni', 'zobrazit_cenu', 'nakupni_cena', 'dodavatel',
  'cena_A', 'cena_B', 'cena_C', 'cena_D', 'cena_E', 'koncova_cena', 'povolene_kategorie'];
const kodyZ = ids => (ids || []).map(id => produkty.find(p => p.id === id)?.kod).filter(Boolean).join(', ');
const cenaKlic = k => k === 'public' ? 'koncova_cena' : 'cena_' + k;

async function exportXlsx() {
  const XLSX = await import(XLSX_URL);
  const rows = produkty.map(p => {
    const a = adm[p.id] || {};
    const r = {
      kod: p.kod, nazev: p.nazev, skupina: p.skupina, skladove_cislo_fimas: p.skladoveCislo || '', ean: p.ean || '', popis: p.popis || '',
      originalni_cisla: parujNaText(p.oem, 'vyrobce', 'cislo'), stroje: parujNaText(p.stroje, 'znacka', 'typ'), jednotka: p.jednotka || 'ks',
      baleni_ks: p.baleni ?? 1, min_odber: p.minOdber ?? 1, vaha_kg: p.vaha ?? '', material: p.material || '', parametry: parujNaText(p.parametry, 'nazev', 'hodnota'),
      srouby: (p.srouby || []).map(s => `${produkty.find(q => q.id === s.productId)?.kod || s.text}${s.pocet ? ': ' + s.pocet : ''}`).join('; '),
      souvisejici: kodyZ(p.souvisejici), alternativy: kodyZ(p.alternativy), skladem: a.skladem ?? p.skladem ?? '', dodaci_lhuta: p.dodaciLhuta || '', stitky: (p.stitky || []).join(', '),
      aktivni: p.aktivni ? 'ano' : 'ne', zobrazit_cenu: p.zobrazitCenu === false ? 'ne' : 'ano', nakupni_cena: a.nakupniCena ?? '', dodavatel: a.dodavatel || '',
      povolene_kategorie: (a.povolene || KATEGORIE).join(',')
    };
    for (const k of CENIKY) r[cenaKlic(k)] = a.ceny?.[k] ?? '';
    return r;
  });
  if (!rows.length) rows.push({ kod: 'AF-DL-001', nazev: 'Dláto 80 mm – vzor', skupina: 'Hroty a dláta', skladove_cislo_fimas: '123456', originalni_cisla: 'Horsch: 23001234', stroje: 'Horsch: Terrano FX; Horsch: Tiger', jednotka: 'ks', baleni_ks: 1, min_odber: 1, vaha_kg: 2.4, material: 'bórová ocel, návar karbidu', parametry: 'Šířka: 80 mm; Tloušťka: 12 mm', srouby: 'SR-M12x40: 2', skladem: 20, dodaci_lhuta: 'do 3 dnů', aktivni: 'ne', zobrazit_cenu: 'ano', nakupni_cena: 400, cena_A: 500, cena_B: 520, cena_C: 540, cena_D: 560, cena_E: 580, koncova_cena: 640, povolene_kategorie: 'A,B,C,D,E' });
  const ws = XLSX.utils.json_to_sheet(rows, { header: SLOUPCE });
  ws['!cols'] = SLOUPCE.map(c => ({ wch: ['nazev', 'popis', 'stroje', 'originalni_cisla', 'parametry', 'material'].includes(c) ? 30 : 12 }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Produkty');
  const nap = XLSX.utils.aoa_to_sheet([['Sloupec', 'Význam'],
    ['kod', 'Kód produktu AGRIFIM, povinný a jedinečný. Podle něj se při importu produkt páruje.'], ['nazev', 'Název (u nového produktu povinný)'],
    ['skupina', SKUPINY.join(', ')], ['originalni_cisla', 'Výrobce: číslo; další výrobce: číslo   (např. Horsch: 23001234; Lemken: 3374100)'],
    ['stroje', 'Značka: typ; značka: typ   (např. Horsch: Terrano FX; Lemken: Juwel 8)'], ['jednotka', JEDNOTKY.join(', ')],
    ['parametry', 'Parametr: hodnota; …   (např. Šířka: 80 mm; Tloušťka: 12 mm)'], ['srouby', 'Kód šroubu: počet kusů; …   (např. SR-M12x40: 2; MAT-M12: 2)'],
    ['souvisejici, alternativy', 'Kódy produktů oddělené čárkou'], ['stitky', STITKY.join(', ')], ['aktivni, zobrazit_cenu', 'ano / ne'],
    ['nakupni_cena', 'Nákupní cena bez DPH (vidí jen admin). Když jsou ceny prázdné, dopočítají se podle přirážek z Cenotvorby.'],
    ['cena_A … cena_E, koncova_cena', 'Prodejní ceny bez DPH. Prázdná buňka = beze změny (nebo dopočet z nákupní ceny). Sloupce mají interní kódy: ' + Object.entries(NAZVY_KATEGORII).map(([k, n]) => (k === 'public' ? 'koncova_cena' : 'cena_' + k) + ' = ' + n).join(', ')],
    ['povolene_kategorie', 'Které kategorie cenu vidí, interními kódy, např. A,B,C = VIP, A+, A (prázdné = všechny)'], ['', 'Obrázky se do Excelu nepřenášejí, přidávají se v kartě produktu.']]);
  nap['!cols'] = [{ wch: 26 }, { wch: 100 }];
  XLSX.utils.book_append_sheet(wb, nap, 'Nápověda');
  XLSX.writeFile(wb, `agrifim-produkty-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function importBox() {
  const box = $('#pImpBox'); box.hidden = false;
  box.innerHTML = `<h2>Import produktů a cen z Excelu</h2>
    <p class="muted" style="margin:0">Soubor .xlsx nebo .csv se sloupci jako v exportu. Vzor i s nápovědou stáhnete tlačítkem „Export do Excelu“. Produkty se párují podle kódu, prázdné buňky nic nepřepíšou.</p>
    <div class="row"><label for="iFile" class="btn small" style="margin:0">Vybrat soubor…</label><input id="iFile" type="file" accept=".xlsx,.xls,.csv" class="sr"><button class="btn ghost small" type="button" id="iClose">Zavřít</button></div>
    <div class="msg" role="status" id="iMsg"></div><div id="iPrev"></div>`;
  box.querySelector('#iClose').onclick = () => { box.hidden = true; };
  box.querySelector('#iFile').addEventListener('change', e => e.target.files[0] && nactiSoubor(e.target.files[0]));
}

function detekce(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return 'utf-8';
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return 'utf-8'; } catch { return 'windows-1250'; }
}

async function nactiSoubor(file) {
  const m = $('#iMsg'); zprava(m, 'Načítám soubor…');
  let rows;
  try {
    const XLSX = await import(XLSX_URL);
    const buf = await file.arrayBuffer();
    const wb = /\.csv$/i.test(file.name) ? XLSX.read(new TextDecoder(detekce(buf)).decode(buf), { type: 'string', FS: ';' }) : XLSX.read(buf);
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });
  } catch (err) { return zprava(m, 'Soubor se nepodařilo přečíst: ' + err.message, 'err'); }
  rows = rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase().replace(/\s+/g, '_').replace(/^cena_([a-e])$/, (_, x) => 'cena_' + x.toUpperCase()).replace(/^oem$/, 'originalni_cisla'), v])));
  const s = v => String(v ?? '').trim();
  const kody = new Map(produkty.map(p => [p.kod.toLowerCase(), p.id]));
  rows.forEach(r => { if (s(r.kod)) kody.set(s(r.kod).toLowerCase(), idZKodu(s(r.kod))); });
  const naId = v => s(v).split(/[,;]+/).map(x => x.trim()).filter(Boolean).map(x => kody.get(x.toLowerCase())).filter(Boolean);
  const chyby = [], plan = [];
  rows.forEach((r, i) => {
    const kod = s(r.kod);
    if (!kod && !s(r.nazev)) return;
    if (!kod) return chyby.push(`Řádek ${i + 2}: chybí kód`);
    const id = idZKodu(kod), stary = produkty.find(p => p.id === id);
    if (!stary && !s(r.nazev)) return chyby.push(`Řádek ${i + 2} (${kod}): nový produkt nemá název`);
    if (s(r.skupina) && !SKUPINY.includes(s(r.skupina))) chyby.push(`Řádek ${i + 2} (${kod}): neznámá skupina „${s(r.skupina)}“`);
    const d = { kod };
    const txt = { nazev: 'nazev', skupina: 'skupina', skladove_cislo_fimas: 'skladoveCislo', ean: 'ean', popis: 'popis', jednotka: 'jednotka', material: 'material', dodaci_lhuta: 'dodaciLhuta' };
    for (const [c, k] of Object.entries(txt)) if (s(r[c])) d[k] = s(r[c]);
    const num = { baleni_ks: 'baleni', min_odber: 'minOdber', vaha_kg: 'vaha' };
    for (const [c, k] of Object.entries(num)) if (cislo(r[c]) != null) d[k] = cislo(r[c]);
    if (s(r.originalni_cisla)) { d.oem = parujText(r.originalni_cisla, 'vyrobce', 'cislo'); d.oemText = oemText(d.oem); }
    if (s(r.stroje)) { d.stroje = parujText(r.stroje, 'znacka', 'typ'); d.znacky = [...new Set(d.stroje.map(x => x.znacka).filter(Boolean))]; }
    if (s(r.parametry)) d.parametry = parujText(r.parametry, 'nazev', 'hodnota');
    if (s(r.srouby)) d.srouby = parujText(r.srouby, 'kod', 'pocet').map(x => x.kod ? x : { kod: x.pocet, pocet: '' }).map(x => { const pid = kody.get(String(x.kod).toLowerCase()); return { productId: pid || null, text: pid ? '' : x.kod, pocet: cislo(x.pocet) }; });
    if (s(r.souvisejici)) d.souvisejici = naId(r.souvisejici);
    if (s(r.alternativy)) d.alternativy = naId(r.alternativy);
    if (s(r.stitky)) d.stitky = s(r.stitky).split(/[,;]+/).map(x => x.trim()).filter(Boolean);
    if (s(r.aktivni)) d.aktivni = anoNe(r.aktivni); else if (!stary) d.aktivni = true;
    if (s(r.zobrazit_cenu)) d.zobrazitCenu = anoNe(r.zobrazit_cenu); else if (!stary) d.zobrazitCenu = true;
    const a = { ...(adm[id] || {}) }; a.ceny = { ...(a.ceny || {}) };
    if (cislo(r.nakupni_cena) != null) a.nakupniCena = cislo(r.nakupni_cena);
    if (s(r.dodavatel)) a.dodavatel = s(r.dodavatel);
    if (cislo(r.skladem) != null) { a.skladem = cislo(r.skladem); d.naSklade = a.skladem > 0; d.skladem = deleteField(); }
    if (s(r.povolene_kategorie)) a.povolene = KATEGORIE.filter(k => s(r.povolene_kategorie).toUpperCase().includes(k)); else if (!a.povolene) a.povolene = [...KATEGORIE];
    let cen = 0;
    for (const k of CENIKY) {
      const v = cislo(r[cenaKlic(k)]);
      if (v != null) { a.ceny[k] = v; cen++; }
      else if (a.ceny[k] == null && a.nakupniCena != null) { a.ceny[k] = cenaZNakupu(a.nakupniCena, k, a.prirazky?.[k]); cen++; }
    }
    plan.push({ id, data: d, adm: a, novy: !stary, cen });
  });
  const nov = plan.filter(p => p.novy).length, cen = plan.reduce((x, p) => x + p.cen, 0);
  zprava(m, plan.length ? `Připraveno: ${plan.length} produktů (${nov} nových, ${plan.length - nov} úprav), ${cen} cen.` : 'V souboru jsem nenašel žádné produkty.', plan.length ? 'ok' : 'err');
  $('#iPrev').innerHTML = (chyby.length ? `<div class="msg err" style="margin-top:10px">${chyby.slice(0, 30).map(esc).join('<br>')}${chyby.length > 30 ? '<br>…' : ''}</div>` : '') +
    (plan.length ? `<div class="scroll" style="max-height:320px;margin-top:10px"><table><thead><tr><th>Kód</th><th>Název</th><th></th><th class="r">Nákup</th>${KATEGORIE.map(k => `<th class="r">${esc(nazevKat(k))}</th>`).join('')}</tr></thead><tbody>${plan.slice(0, 200).map(p => `<tr style="cursor:default"><td>${esc(p.data.kod)}</td><td>${esc(p.data.nazev ?? produkty.find(x => x.id === p.id)?.nazev ?? '')}</td><td>${p.novy ? '<span class="badge ok">nový</span>' : '<span class="badge wait">úprava</span>'}</td><td class="r">${p.adm.nakupniCena ?? ''}</td>${KATEGORIE.map(k => `<td class="r">${p.adm.ceny[k] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
     <div class="row" style="margin-top:12px"><button class="btn" type="button" id="iGo">Nahrát ${plan.length} produktů</button></div>` : '');
  $('#iGo')?.addEventListener('click', e => zapsat(e.target, plan, file.name));
}

async function zapsat(btn, plan, soubor) {
  const m = $('#iMsg'); btn.disabled = true;
  try {
    for (let i = 0; i < plan.length; i += 400) {
      const b = writeBatch(db);
      for (const p of plan.slice(i, i + 400)) b.set(doc(db, 'products', p.id), { ...p.data, updatedAt: serverTimestamp(), ...(p.novy ? { createdAt: serverTimestamp() } : {}) }, { merge: true });
      await b.commit();
      zprava(m, `Nahráno ${Math.min(i + 400, plan.length)} z ${plan.length} produktů…`);
    }
    for (const p of plan) {
      const i = produkty.findIndex(x => x.id === p.id); const nov = { ...(produkty[i] || {}), id: p.id, ...p.data }; delete nov.skladem;
      if (i >= 0) produkty[i] = nov; else produkty.push(nov);
      adm[p.id] = p.adm;
    }
    await zapsatCeny(plan.map(p => p.id));
    addDoc(collection(db, 'priceHistory'), { zdroj: 'import', soubor, produktu: plan.length, at: serverTimestamp() }).catch(() => {});
    zprava(m, `Hotovo: nahráno ${plan.length} produktů a jejich ceny.`, 'ok');
    $('#iPrev').innerHTML = '';
    nacti();
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}
