// Objednávky dodavatelům a adresář dodavatelů agrifim.cz (jen admin)
// suppliers/{id}      = { nazev, ico, dic, ulice, mesto, psc, kontakt, email, telefon, platby, poznamka, updatedAt }
// supplierOrders/{id} = { cislo: OD{rok}-001, supplierId, dodavatel{...kopie}, datum, termin, dodaciAdresa, poznamka,
//                         polozky[{productId|null, kod, nazev, kodDodavatele, jednotka, mnozstvi, cena}], celkem,
//                         status: koncept|odeslana|potvrzena|prijata|storno, naskladneno, createdAt, sentAt, receivedAt }
// Příjem na sklad přičte množství do productAdmin/{id}.skladem a nastaví products/{id}.naSklade = true.
import {
  db, esc, kc, chyba,
  doc, setDoc, deleteDoc, collection, getDocs, serverTimestamp, writeBatch, increment
} from './fb.js';

export const STAVY_OD = {
  koncept: '<span class="badge no">koncept</span>',
  odeslana: '<span class="badge wait">odeslaná</span>',
  potvrzena: '<span class="badge wait">potvrzená</span>',
  prijata: '<span class="badge ok">přijatá na sklad</span>',
  storno: '<span class="badge no">storno</span>'
};
const DPH = 0.21;
const ADRESA_KLIC = 'agrifim-dodaci-adresa';
const dnes = () => new Date().toISOString().slice(0, 10);
const czDatum = iso => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('cs-CZ') : '';
const cislo = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const kc2 = n => (Number(n) || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Kč';
const soucet = l => l.reduce((s, p) => s + (Number(p.mnozstvi) || 0) * (Number(p.cena) || 0), 0);
const norm = s => String(s || '').trim().toLowerCase();

let root, dod = [], obj = [], produkty = [], adm = {}, akt = null, rezim = 'obj';
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { el.className = 'msg ' + typ; el.textContent = t; };

export async function initDodavatele(el) {
  root = el;
  root.innerHTML = `
    <div class="row" style="margin-bottom:14px;justify-content:space-between">
      <div class="row" role="group" aria-label="Zobrazit">
        <button class="btn small" type="button" data-r="obj" aria-pressed="true">Objednávky</button>
        <button class="btn ghost small" type="button" data-r="adr" aria-pressed="false">Adresář dodavatelů</button>
      </div>
      <span class="muted" id="dInfo"></span>
    </div>
    <div id="dObj">
      <div class="row" style="margin-bottom:14px">
        <div><label for="dF" class="sr">Stav</label><select id="dF"><option value="">Všechny objednávky</option><option value="otevrene">Rozpracované a nedodané</option>${Object.keys(STAVY_OD).map(k => `<option value="${k}">${{ koncept: 'Koncepty', odeslana: 'Odeslané', potvrzena: 'Potvrzené', prijata: 'Přijaté na sklad', storno: 'Storno' }[k]}</option>`).join('')}</select></div>
        <div style="flex:1;min-width:200px"><label for="dQ" class="sr">Hledat</label><input id="dQ" type="search" placeholder="Hledat číslo objednávky, dodavatele nebo díl"></div>
        <button class="btn" id="dNova" type="button">Nová objednávka</button>
      </div>
      <div class="msg" id="dMsgTop" style="margin-bottom:14px"></div>
      <div class="card scroll"><table><thead><tr><th>Číslo</th><th>Dodavatel</th><th>Vystavena</th><th>Termín dodání</th><th class="r">Bez DPH</th><th>Stav</th></tr></thead><tbody id="dTab"></tbody></table>
      <p class="muted" id="dPrazdne" hidden>Zatím žádné objednávky dodavatelům.</p></div>
      <div class="card stack" id="dDet" style="margin-top:20px" hidden></div>
    </div>
    <div id="dAdr" hidden>
      <div class="split">
        <div class="card scroll"><div class="row" style="justify-content:space-between;margin-bottom:10px"><h2>Dodavatelé</h2><button class="btn small" type="button" id="aNovy">Nový dodavatel</button></div>
          <table><thead><tr><th>Dodavatel</th><th>Kontakt</th><th class="r">Objednávek</th></tr></thead><tbody id="aTab"></tbody></table>
          <p class="muted" id="aPrazdne" hidden>Zatím žádní dodavatelé. Přidejte prvního.</p></div>
        <div class="card stack" id="aDet"><p class="muted">Vyberte dodavatele, nebo přidejte nového.</p></div>
      </div>
    </div>`;
  root.querySelectorAll('[data-r]').forEach(b => b.onclick = () => prepni(b.dataset.r));
  $('#dF').onchange = tabulka; $('#dQ').oninput = tabulka;
  $('#dNova').onclick = () => editor({ status: 'koncept', polozky: [], datum: dnes(), dodaciAdresa: localStorage.getItem(ADRESA_KLIC) || '' });
  $('#dTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) editor(obj.find(o => o.id === tr.dataset.id)); });
  $('#dTab').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') editor(obj.find(o => o.id === tr.dataset.id)); });
  $('#aNovy').onclick = () => dodavatelForm({});
  $('#aTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) dodavatelForm(dod.find(d => d.id === tr.dataset.id)); });
  $('#aTab').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') dodavatelForm(dod.find(d => d.id === tr.dataset.id)); });
  try {
    const [s, o, p, a] = await Promise.all(['suppliers', 'supplierOrders', 'products', 'productAdmin'].map(n => getDocs(collection(db, n))));
    dod = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => String(x.nazev).localeCompare(String(y.nazev), 'cs'));
    obj = o.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => String(y.cislo).localeCompare(String(x.cislo), 'cs', { numeric: true }));
    produkty = p.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => String(x.kod).localeCompare(String(y.kod), 'cs', { numeric: true }));
    adm = Object.fromEntries(a.docs.map(d => [d.id, d.data()]));
  } catch (err) { zprava($('#dMsgTop'), chyba(err), 'err'); return; }
  tabulka(); adresar();
}

function prepni(r) {
  rezim = r;
  root.querySelectorAll('[data-r]').forEach(b => { const on = b.dataset.r === r; b.setAttribute('aria-pressed', on); b.className = 'btn small' + (on ? '' : ' ghost'); });
  $('#dObj').hidden = r !== 'obj'; $('#dAdr').hidden = r !== 'adr';
}

// ---------- seznam objednávek ----------
function tabulka() {
  const f = $('#dF').value, q = norm($('#dQ').value);
  const rows = obj.filter(o => (!f || (f === 'otevrene' ? ['koncept', 'odeslana', 'potvrzena'].includes(o.status) : o.status === f)) &&
    (!q || [o.cislo, o.dodavatel?.nazev, ...(o.polozky || []).map(p => p.kod + ' ' + p.nazev)].join(' ').toLowerCase().includes(q)));
  $('#dPrazdne').hidden = rows.length > 0;
  const ceka = obj.filter(o => ['odeslana', 'potvrzena'].includes(o.status));
  const po = ceka.filter(o => o.termin && o.termin < dnes()).length;
  $('#dInfo').textContent = ceka.length ? `Čeká na dodání: ${ceka.length}${po ? `, z toho po termínu ${po}` : ''}` : '';
  $('#dTab').innerHTML = rows.map(o => `<tr data-id="${esc(o.id)}" tabindex="0" aria-selected="${o.id === akt?.id}"><td><b>${esc(o.cislo)}</b></td><td>${esc(o.dodavatel?.nazev || '')}</td>
    <td>${esc(czDatum(o.datum))}</td><td>${esc(czDatum(o.termin))}${['odeslana', 'potvrzena'].includes(o.status) && o.termin && o.termin < dnes() ? ' <span class="badge wait">po termínu</span>' : ''}</td>
    <td class="r" style="white-space:nowrap">${kc(soucet(o.polozky || []))}</td><td>${STAVY_OD[o.status] || ''}</td></tr>`).join('');
}

function dalsiCislo() {
  const pref = `OD${new Date().getFullYear()}-`;
  const max = Math.max(0, ...obj.map(o => String(o.cislo || '')).filter(c => c.startsWith(pref)).map(c => Number(c.slice(pref.length)) || 0));
  return pref + String(max + 1).padStart(3, '0');
}

// ---------- editor objednávky ----------
function editor(o) {
  akt = { ...o, polozky: (o.polozky || []).map(p => ({ ...p })) };
  prepni('obj'); tabulka();
  const det = $('#dDet'); det.hidden = false;
  const zamceno = ['prijata', 'storno'].includes(o.status);
  det.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>${o.id ? 'Objednávka ' + esc(o.cislo) : 'Nová objednávka dodavateli'} ${STAVY_OD[o.status] || ''}</h2>
      <button class="btn ghost small" type="button" id="eZav">Zavřít</button></div>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div style="grid-column:span 2"><label for="eDod">Dodavatel</label><select id="eDod"><option value="">– vyberte –</option>${dod.map(d => `<option value="${esc(d.id)}"${d.id === o.supplierId ? ' selected' : ''}>${esc(d.nazev)}</option>`).join('')}</select>
        ${dod.length ? '' : '<small class="muted">Nejdřív přidejte dodavatele v <a href="#" id="eAdr">adresáři</a>.</small>'}</div>
      <div><label for="eDat">Datum objednávky</label><input id="eDat" type="date" value="${esc(o.datum || dnes())}"></div>
      <div><label for="eTer">Požadovaný termín dodání</label><input id="eTer" type="date" value="${esc(o.termin || '')}"></div>
      <div style="grid-column:1/-1"><label for="eAdrs">Dodací adresa <small>(kam má dodavatel zboží dodat)</small></label><input id="eAdrs" value="${esc(o.dodaciAdresa || '')}" placeholder="např. FIMAS s.r.o., sklad AGRIFIM, ulice, obec"></div>
    </div>
    <div class="scroll"><table><thead><tr><th>Díl</th><th>Kód dodavatele</th><th class="r">Množství</th><th class="r">Nákupní cena/j.</th><th class="r">Celkem</th><th></th></tr></thead><tbody id="ePol"></tbody>
    <tfoot><tr><td colspan="4" class="r"><b>Celkem bez DPH</b></td><td class="r" id="eSum"></td><td></td></tr></tfoot></table></div>
    ${zamceno ? '' : `<div class="row">
      <div style="flex:1;min-width:240px"><label for="eAdd" class="sr">Přidat díl</label><input id="eAdd" list="eList" placeholder="Přidat díl z katalogu: začněte psát kód nebo název…"><datalist id="eList">${produkty.map(p => `<option value="${esc(p.kod)} – ${esc(p.nazev)}">`).join('')}</datalist></div>
      <button class="btn ghost" type="button" id="eAddBtn">Přidat</button>
      <button class="btn ghost" type="button" id="eVolna">Položka mimo katalog</button>
      <button class="btn ghost" type="button" id="eVse" title="Přidá všechny díly, které mají v kartě produktu tohoto dodavatele">Díly tohoto dodavatele</button>
    </div>`}
    <div><label for="ePoz">Poznámka pro dodavatele</label><textarea id="ePoz">${esc(o.poznamka || '')}</textarea></div>
    <div class="msg" role="status" id="eMsg"></div>
    <div class="row">
      ${zamceno ? '' : `<button class="btn${o.id ? ' ghost' : ''}" type="button" id="eUloz">${o.status === 'koncept' || !o.status ? 'Uložit koncept' : 'Uložit změny'}</button>`}
      ${!zamceno && (o.status === 'koncept' || !o.status) ? '<button class="btn" type="button" id="eOdes">Uložit jako odeslanou</button>' : ''}
      ${o.id ? '<button class="btn ghost" type="button" id="eTisk">Tisk / PDF</button><button class="btn ghost" type="button" id="eMail">E-mail dodavateli</button>' : ''}
      ${o.status === 'odeslana' ? '<button class="btn ghost" type="button" id="ePotv">Dodavatel potvrdil</button>' : ''}
      ${['odeslana', 'potvrzena'].includes(o.status) ? '<button class="btn" type="button" id="ePrij">Zboží dorazilo: naskladnit</button>' : ''}
      ${['odeslana', 'potvrzena'].includes(o.status) ? '<button class="btn ghost" type="button" id="eSto">Stornovat</button>' : ''}
      ${o.id && o.status === 'koncept' ? '<button class="btn ghost" type="button" id="eDel">Smazat koncept</button>' : ''}
    </div>
    <p class="muted" style="margin:0">${o.status === 'prijata' ? `Zboží přijato na sklad ${o.receivedAt?.toDate ? o.receivedAt.toDate().toLocaleDateString('cs-CZ') : ''}. Množství se přičetlo ke skladové zásobě dílů.`
      : 'Postup: uložit, poslat dodavateli (PDF nebo e-mail), po dodání kliknout na „naskladnit“. Skladová zásoba se zvýší jen u dílů z katalogu a zákazník uvidí jen „Skladem“, ne počet kusů.'}</p>`;
  if (zamceno) det.querySelectorAll('input,select,textarea').forEach(x => x.disabled = true);
  polozky(zamceno);
  const on = (id, f) => { const b = $(id); if (b) b.onclick = f; };
  on('#eZav', () => { det.hidden = true; akt = null; tabulka(); });
  on('#eAdr', e => { e.preventDefault(); prepni('adr'); dodavatelForm({}); });
  const pridat = () => {
    const v = $('#eAdd').value.trim(), kod = v.split(' – ')[0];
    const p = produkty.find(x => x.kod === kod) || produkty.find(x => norm(x.kod) === norm(v));
    if (!p) return zprava($('#eMsg'), 'Díl nenalezen. Vyberte ho ze seznamu, nebo použijte „Položka mimo katalog“.', 'err');
    zprava($('#eMsg'), '');
    pridejProdukt(p);
    $('#eAdd').value = ''; polozky(); $('#eAdd').focus();
  };
  on('#eAddBtn', pridat);
  $('#eAdd')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pridat(); } });
  on('#eVolna', () => { akt.polozky.push({ productId: null, kod: '', nazev: '', kodDodavatele: '', jednotka: 'ks', mnozstvi: 1, cena: 0 }); polozky(); det.querySelector('#ePol tr:last-child input')?.focus(); });
  on('#eVse', () => {
    const d = dod.find(x => x.id === $('#eDod').value);
    if (!d) return zprava($('#eMsg'), 'Nejdřív vyberte dodavatele.', 'err');
    const jeho = produkty.filter(p => norm(adm[p.id]?.dodavatel) && norm(adm[p.id]?.dodavatel) === norm(d.nazev) && !akt.polozky.some(x => x.productId === p.id));
    if (!jeho.length) return zprava($('#eMsg'), `Žádný další díl nemá v kartě produktu dodavatele „${d.nazev}“. Dodavatele u dílu nastavíte v Produktech (pole Dodavatel).`, 'err');
    jeho.forEach(p => pridejProdukt(p, 0));
    polozky(); zprava($('#eMsg'), `Přidáno ${jeho.length} dílů s množstvím 0. Vyplňte, kolik objednat, a nulové řádky se při uložení vynechají.`, 'ok');
  });
  on('#eUloz', e => ulozit(e.target, o.status && o.status !== 'koncept' ? o.status : 'koncept'));
  on('#eOdes', e => ulozit(e.target, 'odeslana'));
  on('#eTisk', () => tisk(akt));
  on('#eMail', () => mail(akt));
  on('#ePotv', e => zmenaStavu(e.target, 'potvrzena'));
  on('#eSto', e => { if (confirm(`Stornovat objednávku ${akt.cislo}?`)) zmenaStavu(e.target, 'storno'); });
  on('#ePrij', e => naskladnit(e.target));
  on('#eDel', smazat);
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function pridejProdukt(p, mn) {
  const x = akt.polozky.find(q => q.productId === p.id);
  if (x) { x.mnozstvi = (Number(x.mnozstvi) || 0) + 1; return; }
  const a = adm[p.id] || {};
  akt.polozky.push({ productId: p.id, kod: p.kod, nazev: p.nazev, kodDodavatele: a.kodDodavatele || '', jednotka: p.jednotka || 'ks', mnozstvi: mn ?? Math.max(1, Number(p.minOdber) || 1), cena: a.nakupniCena ?? 0 });
}

function polozky(zamceno = ['prijata', 'storno'].includes(akt.status)) {
  const tb = $('#ePol'), dis = zamceno ? 'disabled' : '';
  tb.innerHTML = akt.polozky.length ? akt.polozky.map((p, i) => {
    const sk = p.productId ? adm[p.productId]?.skladem : null;
    const info = p.productId ? `<br><small class="muted">${sk != null ? `skladem ${esc(sk)} ${esc(p.jednotka || 'ks')}` : 'sklad neuveden'}</small>` : '';
    const dilBunka = p.productId ? `<b>${esc(p.kod)}</b> ${esc(p.nazev)}${info}`
      : `<input data-i="${i}" data-k="nazev" value="${esc(p.nazev)}" placeholder="Název položky" style="min-height:38px" aria-label="Název položky" ${dis}>`;
    return `<tr style="cursor:default"><td>${dilBunka}</td>
      <td><input data-i="${i}" data-k="kodDodavatele" value="${esc(p.kodDodavatele || '')}" style="width:130px;min-height:38px" aria-label="Kód dodavatele" ${dis}></td>
      <td class="r"><input data-i="${i}" data-k="mnozstvi" type="number" min="0" step="1" value="${esc(p.mnozstvi)}" style="width:90px;min-height:38px" aria-label="Množství" ${dis}></td>
      <td class="r"><input data-i="${i}" data-k="cena" type="number" min="0" step="0.01" value="${esc(p.cena)}" style="width:120px;min-height:38px" aria-label="Nákupní cena za jednotku" ${dis}></td>
      <td class="r" style="white-space:nowrap">${kc((Number(p.mnozstvi) || 0) * (Number(p.cena) || 0))}</td>
      <td>${zamceno ? '' : `<button class="btn ghost small" type="button" data-del="${i}" aria-label="Odebrat položku">✕</button>`}</td></tr>`;
  }).join('') : '<tr style="cursor:default"><td colspan="6" class="muted">Zatím žádné položky. Přidejte díl níže.</td></tr>';
  $('#eSum').textContent = kc(soucet(akt.polozky));
  tb.querySelectorAll('input').forEach(inp => inp.onchange = () => {
    const p = akt.polozky[inp.dataset.i], k = inp.dataset.k;
    p[k] = ['mnozstvi', 'cena'].includes(k) ? (cislo(inp.value) ?? 0) : inp.value.trim();
    polozky();
  });
  tb.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { akt.polozky.splice(b.dataset.del, 1); polozky(); });
}

async function ulozit(btn, status) {
  const m = $('#eMsg'), sid = $('#eDod').value;
  if (!sid) return zprava(m, 'Vyberte dodavatele.', 'err');
  const pol = akt.polozky.filter(p => (Number(p.mnozstvi) || 0) > 0 && (p.productId || p.nazev));
  if (!pol.length) return zprava(m, 'Přidejte aspoň jednu položku s množstvím.', 'err');
  const d = dod.find(x => x.id === sid);
  const data = {
    cislo: akt.cislo || dalsiCislo(), supplierId: sid, datum: $('#eDat').value || dnes(), termin: $('#eTer').value || null,
    dodaciAdresa: $('#eAdrs').value.trim(), poznamka: $('#ePoz').value.trim(),
    dodavatel: { nazev: d.nazev || '', ico: d.ico || '', dic: d.dic || '', ulice: d.ulice || '', mesto: d.mesto || '', psc: d.psc || '', kontakt: d.kontakt || '', email: d.email || '', telefon: d.telefon || '' },
    polozky: pol.map(({ productId, kod, nazev, kodDodavatele, jednotka, mnozstvi, cena }) => ({ productId: productId || null, kod: kod || '', nazev: nazev || '', kodDodavatele: kodDodavatele || '', jednotka: jednotka || 'ks', mnozstvi: Number(mnozstvi) || 0, cena: Number(cena) || 0 })),
    celkem: soucet(pol), status, naskladneno: false, updatedAt: serverTimestamp()
  };
  if (status === 'odeslana' && akt.status !== 'odeslana') data.sentAt = serverTimestamp();
  btn.disabled = true;
  try {
    const ref = akt.id ? doc(db, 'supplierOrders', akt.id) : doc(collection(db, 'supplierOrders'));
    if (!akt.id) data.createdAt = serverTimestamp();
    await setDoc(ref, data, { merge: true });
    if (data.dodaciAdresa) localStorage.setItem(ADRESA_KLIC, data.dodaciAdresa);
    // zapamatovat kód dodavatele u dílu pro příště
    const b = writeBatch(db); let n = 0;
    for (const p of data.polozky) if (p.productId && p.kodDodavatele && adm[p.productId]?.kodDodavatele !== p.kodDodavatele) {
      b.set(doc(db, 'productAdmin', p.productId), { kodDodavatele: p.kodDodavatele }, { merge: true }); adm[p.productId] = { ...adm[p.productId], kodDodavatele: p.kodDodavatele }; n++;
    }
    if (n) b.commit().catch(() => {});
    const nov = { ...akt, ...data, id: ref.id };
    const i = obj.findIndex(x => x.id === ref.id); if (i >= 0) obj[i] = nov; else obj.unshift(nov);
    editor(nov);
    zprava($('#eMsg'), status === 'odeslana' ? 'Uloženo jako odeslaná. Pošlete ji dodavateli e-mailem nebo jako PDF.' : 'Uloženo.', 'ok');
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}

async function zmenaStavu(btn, status) {
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'supplierOrders', akt.id), { status, updatedAt: serverTimestamp(), ...(status === 'potvrzena' ? { confirmedAt: serverTimestamp() } : {}) }, { merge: true });
    const nov = { ...akt, status }; obj[obj.findIndex(x => x.id === akt.id)] = nov; editor(nov);
    zprava($('#eMsg'), status === 'storno' ? 'Objednávka stornována.' : 'Uloženo.', 'ok');
  } catch (err) { zprava($('#eMsg'), chyba(err), 'err'); btn.disabled = false; }
}

async function naskladnit(btn) {
  const kat = akt.polozky.filter(p => p.productId && p.mnozstvi > 0);
  if (!confirm(`Přijmout objednávku ${akt.cislo} na sklad?\n\n${kat.length} dílů z katalogu se přičte ke skladové zásobě. Pokud dorazilo jiné množství, nejdřív ho upravte a uložte.`)) return;
  btn.disabled = true;
  try {
    const b = writeBatch(db);
    for (const p of kat) {
      b.set(doc(db, 'productAdmin', p.productId), { skladem: increment(p.mnozstvi), updatedAt: serverTimestamp() }, { merge: true });
      b.set(doc(db, 'products', p.productId), { naSklade: true }, { merge: true });
    }
    b.set(doc(db, 'supplierOrders', akt.id), { status: 'prijata', naskladneno: true, receivedAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true });
    await b.commit();
    for (const p of kat) adm[p.productId] = { ...adm[p.productId], skladem: (Number(adm[p.productId]?.skladem) || 0) + p.mnozstvi };
    const nov = { ...akt, status: 'prijata', naskladneno: true, receivedAt: { toDate: () => new Date() } };
    obj[obj.findIndex(x => x.id === akt.id)] = nov; editor(nov);
    zprava($('#eMsg'), `Naskladněno: ${kat.length} dílů. Skladová zásoba je aktualizovaná.`, 'ok');
  } catch (err) { zprava($('#eMsg'), chyba(err), 'err'); btn.disabled = false; }
}

async function smazat() {
  if (!confirm(`Smazat koncept objednávky ${akt.cislo}?`)) return;
  try { await deleteDoc(doc(db, 'supplierOrders', akt.id)); obj = obj.filter(o => o.id !== akt.id); $('#dDet').hidden = true; akt = null; tabulka(); }
  catch (err) { zprava($('#eMsg'), chyba(err), 'err'); }
}

// ---------- tisk / PDF a e-mail ----------
function tisk(o) {
  const d = o.dodavatel || {}, bez = soucet(o.polozky || []);
  const w = open('', '_blank');
  if (!w) return alert('Prohlížeč zablokoval nové okno. Povolte prosím vyskakovací okna pro agrifim.cz.');
  w.document.write(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>Objednávka ${esc(o.cislo)}</title>
<style>
@page{size:A4;margin:16mm}body{font:12px/1.5 Inter,Arial,sans-serif;color:#2a2e34;margin:0}
.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #ec7a1c;padding-bottom:12px;margin-bottom:18px}
.top img{height:50px}h1{font:700 22px Montserrat,Arial,sans-serif;margin:0 0 4px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:18px}.cols h3{font:700 11px Arial;text-transform:uppercase;letter-spacing:.05em;color:#646a72;margin:0 0 4px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;color:#646a72;border-bottom:2px solid #e3dfd8;padding:6px}td{padding:6px;border-bottom:1px solid #ece8e2}
.r{text-align:right;white-space:nowrap}.sum td{border:0;padding:3px 6px}.sum .big td{font-weight:700;font-size:14px;border-top:2px solid #2a2e34;padding-top:8px}
.note{margin-top:18px;padding:10px 12px;background:#f7f5f1;border-radius:8px}.foot{margin-top:28px;color:#646a72;font-size:11px}
@media screen{body{max-width:800px;margin:24px auto;padding:0 16px}.print{position:fixed;top:12px;right:12px;font:600 14px Arial;background:#ec7a1c;border:0;border-radius:10px;padding:10px 16px;cursor:pointer}}
@media print{.print{display:none}}
</style></head><body>
<button class="print" onclick="print()">Tisk / uložit jako PDF</button>
<div class="top"><div><h1>Objednávka</h1><div>Číslo <b>${esc(o.cislo)}</b> · ze dne ${esc(czDatum(o.datum))}${o.termin ? ` · požadovaný termín dodání <b>${esc(czDatum(o.termin))}</b>` : ''}</div></div>
<img src="${location.origin}/logo-light.png" alt="AGRIFIM" style="background:#2b2f35;padding:6px 10px;border-radius:8px"></div>
<div class="cols">
  <div><h3>Odběratel</h3><b>FIMAS s.r.o.</b> – divize AGRIFIM<br>Žďárská 424, 592 14 Nové Veselí<br>IČO 26231646, DIČ CZ26231646<br>agrifim.cz · info@fimas.cz · +420 566 667 470${o.dodaciAdresa ? `<h3 style="margin-top:10px">Dodací adresa</h3>${esc(o.dodaciAdresa)}` : ''}</div>
  <div><h3>Dodavatel</h3><b>${esc(d.nazev)}</b><br>${esc(d.ulice || '')}${d.ulice ? '<br>' : ''}${esc([d.psc, d.mesto].filter(Boolean).join(' '))}${d.ico ? '<br>IČO ' + esc(d.ico) : ''}${d.dic ? ', DIČ ' + esc(d.dic) : ''}${d.kontakt ? '<br>' + esc(d.kontakt) : ''}</div>
</div>
<table><thead><tr><th>Kód dodavatele</th><th>Položka</th><th class="r">Množství</th><th class="r">Cena/j. bez DPH</th><th class="r">Celkem bez DPH</th></tr></thead><tbody>
${(o.polozky || []).map(p => `<tr><td>${esc(p.kodDodavatele || '')}</td><td>${esc(p.nazev)}${p.kod ? `<br><small style="color:#646a72">náš kód ${esc(p.kod)}</small>` : ''}</td><td class="r">${esc(p.mnozstvi)} ${esc(p.jednotka || 'ks')}</td><td class="r">${p.cena ? kc2(p.cena) : ''}</td><td class="r">${p.cena ? kc2(p.mnozstvi * p.cena) : ''}</td></tr>`).join('')}
</tbody></table>
${bez ? `<table class="sum" style="width:auto;margin-left:auto;margin-top:10px">
<tr><td>Celkem bez DPH</td><td class="r">${kc2(bez)}</td></tr><tr><td>DPH ${DPH * 100} %</td><td class="r">${kc2(bez * DPH)}</td></tr>
<tr class="big"><td>Celkem s DPH</td><td class="r">${kc2(bez * (1 + DPH))}</td></tr></table>` : ''}
${o.poznamka ? `<div class="note">${esc(o.poznamka).replace(/\n/g, '<br>')}</div>` : ''}
<div class="foot">Prosíme o potvrzení objednávky a termínu dodání na info@fimas.cz.</div>
</body></html>`);
  w.document.close();
}

function mail(o) {
  const d = o.dodavatel || {};
  const radky = (o.polozky || []).map(p => `- ${p.kodDodavatele ? p.kodDodavatele + ' ' : ''}${p.nazev}${p.kod ? ' (náš kód ' + p.kod + ')' : ''}: ${p.mnozstvi} ${p.jednotka || 'ks'}${p.cena ? ' á ' + kc2(p.cena) : ''}`).join('\n');
  const text = `Dobrý den,\n\nobjednáváme u Vás (objednávka ${o.cislo} ze dne ${czDatum(o.datum)}):\n\n${radky}\n\n` +
    `${o.termin ? `Požadovaný termín dodání: ${czDatum(o.termin)}\n` : ''}${o.dodaciAdresa ? `Dodací adresa: ${o.dodaciAdresa}\n` : ''}${o.poznamka ? `\n${o.poznamka}\n` : ''}` +
    `\nProsíme o potvrzení objednávky a termínu dodání.\n\nS pozdravem\nAGRIFIM – FIMAS s.r.o.`;
  location.href = `mailto:${encodeURIComponent(d.email || '')}?subject=${encodeURIComponent('Objednávka ' + o.cislo + ' – AGRIFIM')}&body=${encodeURIComponent(text)}`;
}

// ---------- adresář dodavatelů ----------
function adresar() {
  $('#aPrazdne').hidden = dod.length > 0;
  $('#aTab').innerHTML = dod.map(d => `<tr data-id="${esc(d.id)}" tabindex="0"><td><b>${esc(d.nazev)}</b>${d.ico ? `<br><small class="muted">IČO ${esc(d.ico)}</small>` : ''}</td>
    <td>${esc(d.kontakt || '')}${d.email ? `<br><small class="muted">${esc(d.email)}</small>` : ''}</td><td class="r">${obj.filter(o => o.supplierId === d.id).length}</td></tr>`).join('');
}

const POLE = [['nazev', 'Název firmy', 'full'], ['ico', 'IČO'], ['dic', 'DIČ'], ['ulice', 'Ulice a číslo', 'full'], ['mesto', 'Obec'], ['psc', 'PSČ'],
  ['kontakt', 'Kontaktní osoba'], ['telefon', 'Telefon'], ['email', 'E-mail pro objednávky', 'full'], ['platby', 'Platební a dodací podmínky', 'full']];

function dodavatelForm(d) {
  const el = $('#aDet');
  const jeho = d.id ? obj.filter(o => o.supplierId === d.id) : [];
  el.innerHTML = `<h2>${d.id ? esc(d.nazev) : 'Nový dodavatel'}</h2>
    <form class="stack" id="aF" novalidate>
      <div class="grid2">${POLE.map(([k, n, c]) => `<div${c ? ' class="full"' : ''}><label for="a_${k}">${n}</label><input id="a_${k}" value="${esc(d[k] || '')}"${k === 'email' ? ' type="email"' : ''}${k === 'ico' ? ' inputmode="numeric" maxlength="8"' : ''}></div>`).join('')}
        <div class="full"><label for="a_poznamka">Interní poznámka</label><textarea id="a_poznamka">${esc(d.poznamka || '')}</textarea></div></div>
      <div class="msg" role="status" id="aMsg"></div>
      <div class="row"><button class="btn" type="submit">Uložit dodavatele</button>${d.id ? '<button class="btn ghost" type="button" id="aObj">Nová objednávka</button>' : ''}
        ${d.ico ? `<a href="https://ares.gov.cz/ekonomicke-subjekty?ico=${encodeURIComponent(d.ico)}" target="_blank" rel="noopener">ARES</a>` : ''}
        ${d.id && !jeho.length ? '<button class="btn ghost" type="button" id="aDel">Smazat</button>' : ''}</div>
    </form>
    ${jeho.length ? `<h3>Objednávky u dodavatele</h3><ul style="margin:0;padding-left:20px">${jeho.slice(0, 20).map(o => `<li><a href="#" data-o="${esc(o.id)}">${esc(o.cislo)}</a> · ${esc(czDatum(o.datum))} · ${kc(soucet(o.polozky || []))} · ${STAVY_OD[o.status] || ''}</li>`).join('')}</ul>` : ''}`;
  el.querySelector('#aF').onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries([...POLE.map(([k]) => k), 'poznamka'].map(k => [k, el.querySelector('#a_' + k).value.trim()]));
    if (!data.nazev) return zprava(el.querySelector('#aMsg'), 'Vyplňte název firmy.', 'err');
    if (dod.some(x => x.id !== d.id && norm(x.nazev) === norm(data.nazev))) return zprava(el.querySelector('#aMsg'), 'Dodavatel s tímto názvem už v adresáři je.', 'err');
    data.updatedAt = serverTimestamp();
    e.submitter.disabled = true;
    try {
      const ref = d.id ? doc(db, 'suppliers', d.id) : doc(collection(db, 'suppliers'));
      await setDoc(ref, data, { merge: true });
      const nov = { ...d, ...data, id: ref.id };
      const i = dod.findIndex(x => x.id === ref.id); if (i >= 0) dod[i] = nov; else dod.push(nov);
      dod.sort((x, y) => String(x.nazev).localeCompare(String(y.nazev), 'cs'));
      adresar(); dodavatelForm(nov); zprava(el.querySelector('#aMsg'), 'Uloženo.', 'ok');
    } catch (err) { zprava(el.querySelector('#aMsg'), chyba(err), 'err'); e.submitter.disabled = false; }
  };
  const ob = el.querySelector('#aObj'); if (ob) ob.onclick = () => editor({ status: 'koncept', polozky: [], datum: dnes(), supplierId: d.id, dodaciAdresa: localStorage.getItem(ADRESA_KLIC) || '' });
  const del = el.querySelector('#aDel'); if (del) del.onclick = async () => {
    if (!confirm(`Smazat dodavatele ${d.nazev}?`)) return;
    try { await deleteDoc(doc(db, 'suppliers', d.id)); dod = dod.filter(x => x.id !== d.id); adresar(); el.innerHTML = '<p class="msg ok">Dodavatel smazán.</p>'; }
    catch (err) { zprava(el.querySelector('#aMsg'), chyba(err), 'err'); }
  };
  el.querySelectorAll('[data-o]').forEach(a => a.onclick = e => { e.preventDefault(); editor(obj.find(o => o.id === a.dataset.o)); });
}
