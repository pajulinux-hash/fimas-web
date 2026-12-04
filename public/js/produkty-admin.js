// Administrace produktů agrifim.cz: založení a úprava produktu, ceny A–E, fotka, import a export Excelu
import {
  db, esc, kc, chyba, KATEGORIE, SKUPINY, ZNACKY, idZKodu,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp, writeBatch, addDoc
} from './fb.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const CENIKY = [...KATEGORIE, 'public'];          // public = koncová cena (zatím se nezobrazuje)
const SLOUPCE = ['kod', 'nazev', 'skupina', 'oem', 'znacky', 'stroje', 'popis', 'parametry', 'jednotka', 'aktivni', 'cena_A', 'cena_B', 'cena_C', 'cena_D', 'cena_E', 'koncova_cena'];

let root, produkty = [], ceny = {}, vybrany = null, novy = false;
const $ = sel => root.querySelector(sel);
const zprava = (el, text, typ = '') => { el.className = 'msg ' + typ; el.textContent = text; };
const cenaKlic = k => k === 'public' ? 'koncova_cena' : 'cena_' + k;
const seznamText = v => Array.isArray(v) ? v.join(', ') : (v || '');
const naSeznam = v => String(v ?? '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
const cislo = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const anoNe = v => v === true || /^(1|ano|a|true|yes|y|x)$/i.test(String(v ?? '').trim());

export function initProdukty(el) {
  root = el;
  root.innerHTML = `
    <div class="row" style="margin-bottom:14px">
      <div><label for="pSk" class="sr">Skupina</label><select id="pSk"><option value="">Všechny skupiny</option>${SKUPINY.map(s => `<option>${esc(s)}</option>`).join('')}</select></div>
      <div style="flex:1;min-width:200px"><label for="pQ" class="sr">Hledat</label><input id="pQ" type="search" placeholder="Hledat kód, název, OEM číslo, stroj"></div>
      <button class="btn" type="button" id="pNovy">Nový produkt</button>
      <button class="btn ghost" type="button" id="pImp">Import z Excelu</button>
      <button class="btn ghost" type="button" id="pExp">Export do Excelu</button>
    </div>
    <div class="card stack" id="pImpBox" hidden></div>
    <div class="split" style="margin-top:14px">
      <div class="card scroll">
        <table>
          <thead><tr><th>Kód</th><th>Název</th><th>Skupina</th><th>Cena A</th><th>Stav</th></tr></thead>
          <tbody id="pTab"></tbody>
        </table>
        <p class="muted" id="pPrazdne" hidden>Zatím žádné produkty. Založte první, nebo je nahrajte z Excelu.</p>
      </div>
      <div class="card stack" id="pDet"><p class="muted">Vyberte produkt v seznamu, nebo založte nový.</p></div>
    </div>`;
  $('#pSk').addEventListener('change', tabulka);
  $('#pQ').addEventListener('input', tabulka);
  $('#pNovy').addEventListener('click', () => { vybrany = null; novy = true; tabulka(); formular({}); });
  $('#pImp').addEventListener('click', importBox);
  $('#pExp').addEventListener('click', exportXlsx);
  $('#pTab').addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) otevri(tr.dataset.id); });
  $('#pTab').addEventListener('keydown', e => { const tr = e.target.closest('tr'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); otevri(tr.dataset.id); } });
  nacti();
}

async function nacti() {
  try {
    const [p, ...c] = await Promise.all([getDocs(collection(db, 'products')), ...CENIKY.map(k => getDoc(doc(db, 'priceLists', k)))]);
    produkty = p.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.kod).localeCompare(String(b.kod), 'cs', { numeric: true }));
    ceny = Object.fromEntries(CENIKY.map((k, i) => [k, c[i].data()?.prices || {}]));
  } catch (err) { $('#pDet').innerHTML = `<p class="msg err">${esc(chyba(err))}</p>`; return; }
  tabulka();
}

function tabulka() {
  const sk = $('#pSk').value, q = $('#pQ').value.trim().toLowerCase();
  const rows = produkty.filter(p => (!sk || p.skupina === sk) && (!q || [p.kod, p.nazev, seznamText(p.oem), seznamText(p.znacky), p.stroje].join(' ').toLowerCase().includes(q)));
  $('#pPrazdne').hidden = rows.length > 0;
  $('#pTab').innerHTML = rows.map(p => `<tr data-id="${esc(p.id)}" tabindex="0" aria-selected="${p.id === vybrany}">
    <td><b>${esc(p.kod)}</b></td><td>${esc(p.nazev)}<br><small class="muted">${esc(seznamText(p.oem))}</small></td><td>${esc(p.skupina || '')}</td>
    <td style="white-space:nowrap">${ceny.A[p.id] != null ? kc(ceny.A[p.id]) : '<span class="muted">–</span>'}</td>
    <td>${p.aktivni ? '<span class="badge ok">na webu</span>' : '<span class="badge no">skrytý</span>'}</td></tr>`).join('');
}

function otevri(id) { vybrany = id; novy = false; tabulka(); formular(produkty.find(p => p.id === id)); }

function formular(p) {
  const det = $('#pDet');
  det.innerHTML = `
    <h2>${novy ? 'Nový produkt' : esc(p.nazev)}</h2>
    <form class="stack" id="pForm" novalidate>
      <div class="grid2">
        <div><label for="fKod">Kód produktu</label><input id="fKod" value="${esc(p.kod || '')}" ${novy ? '' : 'readonly'} required></div>
        <div><label for="fSk">Skupina</label><select id="fSk">${SKUPINY.map(s => `<option${s === p.skupina ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
        <div class="full"><label for="fNaz">Název</label><input id="fNaz" value="${esc(p.nazev || '')}" required></div>
        <div class="full"><label for="fOem">OEM čísla <small>(oddělte čárkou)</small></label><input id="fOem" value="${esc(seznamText(p.oem))}"></div>
        <div class="full"><fieldset><legend>Značky strojů</legend><div class="row">${ZNACKY.map(z => `<label class="check" style="margin:0"><input type="checkbox" name="zn" value="${esc(z)}"${(p.znacky || []).includes(z) ? ' checked' : ''}><span>${esc(z)}</span></label>`).join('')}</div></fieldset></div>
        <div class="full"><label for="fStr">Stroje / typy <small>(např. Juwel 8, Terrano FX)</small></label><input id="fStr" value="${esc(p.stroje || '')}"></div>
        <div class="full"><label for="fPop">Popis</label><textarea id="fPop">${esc(p.popis || '')}</textarea></div>
        <div><label for="fPar">Parametry <small>(rozměr, materiál…)</small></label><input id="fPar" value="${esc(p.parametry || '')}"></div>
        <div><label for="fJed">Jednotka</label><input id="fJed" value="${esc(p.jednotka || 'ks')}"></div>
      </div>
      <h3>Ceny bez DPH (Kč)</h3>
      <div class="grid2" style="grid-template-columns:repeat(3,minmax(0,1fr))">
        ${CENIKY.map(k => `<div><label for="c_${k}">${k === 'public' ? 'Koncová cena' : 'Kategorie ' + k}</label><input id="c_${k}" type="number" min="0" step="0.01" value="${esc(ceny[k]?.[p.id] ?? '')}"></div>`).join('')}
      </div>
      <h3>Fotka</h3>
      <div class="row"><img id="fImg" alt="" style="max-width:180px;max-height:140px;border-radius:8px;background:#fff" hidden>
        <div><label for="fFoto" class="btn ghost small" style="margin:0">Vybrat fotku…</label><input id="fFoto" type="file" accept="image/*" class="sr"><p class="muted" style="margin:6px 0 0;font-size:13px">Zmenší se automaticky na 900 px.</p></div></div>
      <label class="check"><input type="checkbox" id="fAkt"${p.aktivni ?? true ? ' checked' : ''}><span>Zobrazit na webu</span></label>
      <div class="msg" role="status" id="fMsg"></div>
      <div class="row"><button class="btn" type="submit">Uložit produkt</button>${novy ? '' : '<button class="btn ghost" type="button" id="fDel">Smazat</button>'}</div>
    </form>`;
  let foto = null;
  if (!novy) getDoc(doc(db, 'productImages', p.id)).then(s => { if (s.exists()) { $('#fImg').src = s.data().data; $('#fImg').hidden = false; } }).catch(() => {});
  $('#fFoto').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try { foto = await zmensi(f); $('#fImg').src = foto; $('#fImg').hidden = false; } catch (err) { zprava($('#fMsg'), 'Fotku se nepodařilo načíst.', 'err'); }
  });
  $('#pForm').addEventListener('submit', e => ulozit(e, p, () => foto));
  $('#fDel')?.addEventListener('click', () => smazat(p));
  if (matchMedia('(max-width:860px)').matches) det.scrollIntoView({ behavior: 'smooth' });
}

// Zmenšení fotky v prohlížeči: max 900 px, WebP, aby se vešla do dokumentu databáze (limit 1 MB)
function zmensi(file) {
  return new Promise((ok, fail) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let q = 0.85, out = c.toDataURL('image/webp', q);
      while (out.length > 700000 && q > 0.4) { q -= 0.15; out = c.toDataURL('image/webp', q); }
      ok(out);
    };
    img.onerror = fail; img.src = url;
  });
}

async function ulozit(e, p, foto) {
  e.preventDefault();
  const m = $('#fMsg'), kod = $('#fKod').value.trim(), nazev = $('#fNaz').value.trim();
  if (!kod) return zprava(m, 'Vyplňte kód produktu.', 'err');
  if (!nazev) return zprava(m, 'Vyplňte název.', 'err');
  const id = novy ? idZKodu(kod) : p.id;
  if (novy && produkty.some(x => x.id === id)) return zprava(m, 'Produkt s tímto kódem už existuje.', 'err');
  const data = {
    kod, nazev, skupina: $('#fSk').value, oem: naSeznam($('#fOem').value),
    znacky: [...root.querySelectorAll('input[name=zn]:checked')].map(x => x.value),
    stroje: $('#fStr').value.trim(), popis: $('#fPop').value.trim(), parametry: $('#fPar').value.trim(),
    jednotka: $('#fJed').value.trim() || 'ks', aktivni: $('#fAkt').checked, updatedAt: serverTimestamp()
  };
  if (novy) data.createdAt = serverTimestamp();
  const b = writeBatch(db), zmeny = {};
  b.set(doc(db, 'products', id), data, { merge: true });
  for (const k of CENIKY) {
    const v = cislo($(`#c_${k}`).value), stara = ceny[k][id] ?? null;
    if (v !== stara) { zmeny[k] = { pred: stara, po: v }; ceny[k][id] = v; b.set(doc(db, 'priceLists', k), { prices: { [id]: v }, updatedAt: serverTimestamp() }, { merge: true }); }
  }
  const f = foto(); if (f) { b.set(doc(db, 'productImages', id), { data: f, updatedAt: serverTimestamp() }); data.maFoto = true; b.set(doc(db, 'products', id), { maFoto: true }, { merge: true }); }
  e.submitter.disabled = true;
  try {
    await b.commit();
    if (Object.keys(zmeny).length) addDoc(collection(db, 'priceHistory'), { productId: id, kod, zmeny, zdroj: 'formulář', at: serverTimestamp() }).catch(() => {});
    const i = produkty.findIndex(x => x.id === id), nov = { ...(produkty[i] || {}), id, ...data };
    if (i >= 0) produkty[i] = nov; else produkty.push(nov);
    vybrany = id; novy = false; tabulka(); formular(nov);
    zprava($('#fMsg'), 'Uloženo.', 'ok');
  } catch (err) { zprava(m, chyba(err), 'err'); e.submitter.disabled = false; }
}

async function smazat(p) {
  if (!confirm(`Opravdu smazat produkt ${p.kod} – ${p.nazev}? Smaže se i jeho fotka a ceny.`)) return;
  try {
    const b = writeBatch(db);
    b.delete(doc(db, 'products', p.id)); b.delete(doc(db, 'productImages', p.id));
    for (const k of CENIKY) if (p.id in ceny[k]) { delete ceny[k][p.id]; b.set(doc(db, 'priceLists', k), { prices: ceny[k], updatedAt: serverTimestamp() }); }
    await b.commit();
    produkty = produkty.filter(x => x.id !== p.id); vybrany = null; tabulka();
    $('#pDet').innerHTML = '<p class="msg ok">Produkt smazán.</p>';
  } catch (err) { zprava($('#fMsg'), chyba(err), 'err'); }
}

// ---------- Excel ----------
async function exportXlsx() {
  const XLSX = await import(XLSX_URL);
  const rows = produkty.map(p => {
    const r = { kod: p.kod, nazev: p.nazev, skupina: p.skupina, oem: seznamText(p.oem), znacky: seznamText(p.znacky), stroje: p.stroje || '', popis: p.popis || '', parametry: p.parametry || '', jednotka: p.jednotka || 'ks', aktivni: p.aktivni ? 'ano' : 'ne' };
    for (const k of CENIKY) r[cenaKlic(k)] = ceny[k][p.id] ?? '';
    return r;
  });
  if (!rows.length) rows.push({ kod: 'PR-001', nazev: 'Radlice pluhu – vzor', skupina: SKUPINY[0], oem: '3374100, 3374101', znacky: 'Lemken', stroje: 'Juwel 8', popis: '', parametry: '16", 12 mm', jednotka: 'ks', aktivni: 'ne', cena_A: 1250, cena_B: 1190, cena_C: 1130, cena_D: 1080, cena_E: 1020, koncova_cena: 1490 });
  const ws = XLSX.utils.json_to_sheet(rows, { header: SLOUPCE });
  ws['!cols'] = SLOUPCE.map(c => ({ wch: ['nazev', 'popis', 'stroje'].includes(c) ? 30 : c === 'oem' ? 22 : 12 }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Produkty');
  const nap = XLSX.utils.aoa_to_sheet([
    ['Sloupec', 'Význam'], ['kod', 'Kód produktu, povinný a jedinečný. Podle něj se při importu produkt aktualizuje.'],
    ['nazev', 'Název, povinný'], ['skupina', 'Jedna z: ' + SKUPINY.join(', ')], ['oem', 'OEM čísla oddělená čárkou'],
    ['znacky', 'Značky strojů oddělené čárkou: ' + ZNACKY.join(', ')], ['stroje', 'Typy strojů volným textem'],
    ['aktivni', 'ano = zobrazit na webu, ne = skrýt'], ['cena_A … cena_E', 'Pevná cena bez DPH pro cenovou kategorii. Prázdná buňka = cena se nemění.'],
    ['koncova_cena', 'Koncová cena bez DPH (zatím se na webu nezobrazuje)']
  ]);
  nap['!cols'] = [{ wch: 18 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, nap, 'Nápověda');
  XLSX.writeFile(wb, `agrifim-produkty-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function importBox() {
  const box = $('#pImpBox'); box.hidden = false;
  box.innerHTML = `<h2>Import produktů a cen z Excelu</h2>
    <p class="muted" style="margin:0">Soubor .xlsx nebo .csv se sloupci jako v exportu (kod, nazev, skupina, oem, znacky, stroje, popis, parametry, jednotka, aktivni, cena_A … cena_E, koncova_cena). Vzor získáte tlačítkem „Export do Excelu“. Produkty se párují podle kódu; prázdné buňky nic nepřepíšou.</p>
    <div class="row"><label for="iFile" class="btn small" style="margin:0">Vybrat soubor…</label><input id="iFile" type="file" accept=".xlsx,.xls,.csv" class="sr"><button class="btn ghost small" type="button" id="iClose">Zavřít</button></div>
    <div class="msg" role="status" id="iMsg"></div><div id="iPrev"></div>`;
  box.querySelector('#iClose').onclick = () => { box.hidden = true; };
  box.querySelector('#iFile').addEventListener('change', e => e.target.files[0] && nactiSoubor(e.target.files[0]));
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
  // názvy sloupců bez ohledu na velikost písmen a mezery
  rows = rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase().replace(/\s+/g, '_').replace(/^cena_([a-e])$/, (_, x) => 'cena_' + x.toUpperCase()), v])));
  const chyby = [], plan = [];
  rows.forEach((r, i) => {
    const kod = String(r.kod ?? '').trim();
    if (!kod && !String(r.nazev ?? '').trim()) return;
    if (!kod) return chyby.push(`Řádek ${i + 2}: chybí kód`);
    const id = idZKodu(kod), stary = produkty.find(p => p.id === id);
    if (!stary && !String(r.nazev ?? '').trim()) return chyby.push(`Řádek ${i + 2} (${kod}): nový produkt nemá název`);
    if (r.skupina && !SKUPINY.includes(String(r.skupina).trim())) chyby.push(`Řádek ${i + 2} (${kod}): neznámá skupina „${r.skupina}“, uloží se, ale nezobrazí v dlaždici`);
    const data = { kod };
    for (const k of ['nazev', 'skupina', 'stroje', 'popis', 'parametry', 'jednotka']) if (String(r[k] ?? '').trim() !== '') data[k] = String(r[k]).trim();
    if (String(r.oem ?? '').trim()) data.oem = naSeznam(r.oem);
    if (String(r.znacky ?? '').trim()) data.znacky = naSeznam(r.znacky);
    if (String(r.aktivni ?? '').trim() !== '') data.aktivni = anoNe(r.aktivni); else if (!stary) data.aktivni = true;
    const c = {};
    for (const k of CENIKY) { const v = cislo(r[cenaKlic(k)]); if (v != null) c[k] = v; }
    plan.push({ id, data, ceny: c, novy: !stary });
  });
  const nov = plan.filter(p => p.novy).length, cen = plan.reduce((s, p) => s + Object.keys(p.ceny).length, 0);
  zprava(m, plan.length ? `Připraveno: ${plan.length} produktů (${nov} nových, ${plan.length - nov} úprav), ${cen} cen.` : 'V souboru jsem nenašel žádné produkty.', plan.length ? 'ok' : 'err');
  $('#iPrev').innerHTML = (chyby.length ? `<div class="msg err" style="margin-top:10px">${chyby.slice(0, 30).map(esc).join('<br>')}${chyby.length > 30 ? '<br>…' : ''}</div>` : '') +
    (plan.length ? `<div class="scroll" style="max-height:320px;margin-top:10px"><table><thead><tr><th>Kód</th><th>Název</th><th></th>${KATEGORIE.map(k => `<th>${k}</th>`).join('')}</tr></thead><tbody>${plan.slice(0, 200).map(p => `<tr><td>${esc(p.data.kod)}</td><td>${esc(p.data.nazev ?? produkty.find(x => x.id === p.id)?.nazev ?? '')}</td><td>${p.novy ? '<span class="badge ok">nový</span>' : '<span class="badge wait">úprava</span>'}</td>${KATEGORIE.map(k => `<td>${p.ceny[k] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
     <div class="row" style="margin-top:12px"><button class="btn" type="button" id="iGo">Nahrát ${plan.length} produktů</button></div>` : '');
  $('#iGo')?.addEventListener('click', e => zapsat(e.target, plan, file.name));
}

// CSV z českého Excelu bývá ve windows-1250; UTF-8 poznáme podle BOM nebo platné sekvence
function detekce(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return 'utf-8';
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return 'utf-8'; } catch { return 'windows-1250'; }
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
    const b = writeBatch(db);
    for (const k of CENIKY) {
      const zm = Object.fromEntries(plan.filter(p => k in p.ceny).map(p => [p.id, p.ceny[k]]));
      if (Object.keys(zm).length) { b.set(doc(db, 'priceLists', k), { prices: zm, updatedAt: serverTimestamp() }, { merge: true }); Object.assign(ceny[k], zm); }
    }
    await b.commit();
    addDoc(collection(db, 'priceHistory'), { zdroj: 'import', soubor, produktu: plan.length, at: serverTimestamp() }).catch(() => {});
    zprava(m, `Hotovo: nahráno ${plan.length} produktů a jejich ceny.`, 'ok');
    $('#iPrev').innerHTML = '';
    nacti();
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}
