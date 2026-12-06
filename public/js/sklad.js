// Skladové hospodářství agrifim.cz (jen admin)
// productAdmin/{id}: skladem, minZasoba, lhutaDni (dodací lhůta dodavatele), umisteni, prumerNakup, posledniNakup
// stockMoves/{id}   = { datum, typ: prijem|vydej|inventura|storno|historie, productId, kod, nazev, mnozstvi (+ příjem / − výdej), cena,
//                       doklad, dokladTyp: prijemka|faktura|inventura|import, refId, poznamka, ts }
//                       typ „historie“ = starší prodeje jen pro predikci, zásobu nemění
// stockReceipts/{id}= { cislo: PR{rok}-0001, datum, dodavatel, supplierOrderId, supplierOrderCislo, dodaciList, polozky[...], celkem, poznamka }
// adminSettings/sklad = { lhuta: 21, pokryti: 60, servis: 95 }
import { db, esc, kc, chyba, doc, getDoc, setDoc, collection, getDocs, serverTimestamp, runTransaction } from './fb.js';
import { dalsiCisloTx, dnes, zaDni, czDatum, r2, cislo, kc2, mn, norm } from './doklady.js';
import { OTEVRENE, zbyva } from './objednavky.js';

const SKLAD_VYCHOZI = { lhuta: 21, pokryti: 60, servis: 95 };
const TYPY_POHYBU = { prijem: 'příjem', vydej: 'výdej', inventura: 'inventura', storno: 'storno výdeje', historie: 'historie prodejů' };
const Z = { 80: 0.84, 85: 1.04, 90: 1.28, 95: 1.65, 97: 1.88, 98: 2.05, 99: 2.33 };
const DEN = 864e5;

let root, produkty = [], adm = {}, pohyby = [], prijemky = [], objednavky = [], od = [], dodavatele = [], nast = { ...SKLAD_VYCHOZI }, pred = {}, rezim = 'zasoby';
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { if (el) { el.className = 'msg ' + typ; el.textContent = t; } };

export async function initSklad(el) {
  root = el;
  root.innerHTML = `
    <div class="kpis">
      <div class="kpi"><b id="sk1">–</b><span>skladová hodnota (nákup)</span></div>
      <div class="kpi"><b id="sk2">–</b><span>dílů skladem</span></div>
      <div class="kpi"><b id="sk3">–</b><span>doporučeno objednat</span></div>
      <div class="kpi"><b id="sk4">–</b><span>chybí pro nedodané objednávky</span></div>
    </div>
    <div class="row" style="margin-bottom:14px" role="group" aria-label="Zobrazit">
      <button class="btn small" type="button" data-r="zasoby" aria-pressed="true">Zásoby a predikce</button>
      <button class="btn ghost small" type="button" data-r="navrh" aria-pressed="false">Návrh objednávek</button>
      <button class="btn ghost small" type="button" data-r="prijemky" aria-pressed="false">Příjemky</button>
      <button class="btn ghost small" type="button" data-r="pohyby" aria-pressed="false">Pohyby</button>
      <button class="btn ghost small" type="button" data-r="nastaveni" aria-pressed="false">Nastavení a import</button>
    </div>
    <div class="msg" id="sMsgTop" style="margin-bottom:14px"></div>
    <div id="v-zasoby">
      <div class="row" style="margin-bottom:14px">
        <div><label for="zF" class="sr">Filtr</label><select id="zF"><option value="">Všechny díly</option><option value="objednat">Objednat (hned nebo brzy)</option><option value="skladem">Skladem</option><option value="nula">Nulová nebo záporná zásoba</option><option value="pohyb">S prodejem za poslední rok</option></select></div>
        <div style="flex:1;min-width:200px"><label for="zQ" class="sr">Hledat</label><input id="zQ" type="search" placeholder="Hledat kód, číslo FIMAS, název nebo dodavatele"></div>
        <button class="btn" id="zPrij" type="button">Nová příjemka</button>
      </div>
      <div class="card scroll"><table><thead><tr><th>Díl</th><th class="r">Skladem</th><th class="r">Rezerv.</th><th class="r">Objednáno</th><th class="r">Spotřeba / měsíc</th><th class="r">Vydrží</th><th class="r">Doporučeno</th><th>Stav</th></tr></thead><tbody id="zTab"></tbody></table>
      <p class="muted" id="zPrazdne" hidden>Žádné díly v tomto výběru.</p></div>
    </div>
    <div id="v-navrh" hidden></div>
    <div id="v-prijemky" hidden>
      <div class="row" style="margin-bottom:14px"><button class="btn" id="pNova" type="button">Nová příjemka</button><span class="muted">Příjemku ze zboží od dodavatele vytvoříte i v Objednávkách dodavatelům tlačítkem „Zboží dorazilo: naskladnit“.</span></div>
      <div class="card scroll"><table><thead><tr><th>Číslo</th><th>Datum</th><th>Dodavatel</th><th>Dodací list</th><th class="r">Položek</th><th class="r">Nákup bez DPH</th></tr></thead><tbody id="pTab"></tbody></table>
      <p class="muted" id="pPrazdne" hidden>Zatím žádné příjemky.</p></div>
    </div>
    <div id="v-pohyby" hidden>
      <div class="row" style="margin-bottom:14px">
        <div><label for="hF" class="sr">Typ</label><select id="hF"><option value="">Všechny pohyby</option>${Object.entries(TYPY_POHYBU).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></div>
        <div style="flex:1;min-width:200px"><label for="hQ" class="sr">Hledat</label><input id="hQ" type="search" placeholder="Hledat díl, doklad nebo odběratele"></div>
      </div>
      <div class="card scroll"><table><thead><tr><th>Datum</th><th>Typ</th><th>Díl</th><th class="r">Množství</th><th class="r">Cena/j.</th><th>Doklad</th></tr></thead><tbody id="hTab"></tbody></table>
      <p class="muted" id="hPrazdne" hidden>Zatím žádné pohyby.</p></div>
    </div>
    <div id="v-nastaveni" hidden></div>
    <div class="card stack" id="sDet" style="margin-top:20px" hidden></div>`;
  root.querySelectorAll('[data-r]').forEach(b => b.onclick = () => prepni(b.dataset.r));
  $('#zF').onchange = zasoby; $('#zQ').oninput = zasoby;
  $('#hF').onchange = pohybyTab; $('#hQ').oninput = pohybyTab;
  $('#zPrij').onclick = $('#pNova').onclick = () => prijemkaForm({});
  $('#zTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) karta(tr.dataset.id); });
  $('#zTab').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') karta(tr.dataset.id); });
  $('#pTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) prijemkaDetail(prijemky.find(p => p.id === tr.dataset.id)); });
  await nacti();
}

async function nacti() {
  try {
    const [p, a, m, r, o, s, d, n] = await Promise.all(['products', 'productAdmin', 'stockMoves', 'stockReceipts', 'orders', 'supplierOrders', 'suppliers'].map(c => getDocs(collection(db, c)))
      .concat(getDoc(doc(db, 'adminSettings', 'sklad'))));
    produkty = p.docs.map(x => ({ id: x.id, ...x.data() })).sort((x, y) => String(x.kod).localeCompare(String(y.kod), 'cs', { numeric: true }));
    adm = Object.fromEntries(a.docs.map(x => [x.id, x.data()]));
    pohyby = m.docs.map(x => ({ id: x.id, ...x.data() })).sort((x, y) => String(y.datum).localeCompare(String(x.datum)) || (y.ts?.toMillis?.() || 0) - (x.ts?.toMillis?.() || 0));
    prijemky = r.docs.map(x => ({ id: x.id, ...x.data() })).sort((x, y) => String(y.cislo).localeCompare(String(x.cislo), 'cs', { numeric: true }));
    objednavky = o.docs.map(x => ({ id: x.id, ...x.data() }));
    od = s.docs.map(x => ({ id: x.id, ...x.data() }));
    dodavatele = d.docs.map(x => ({ id: x.id, ...x.data() }));
    nast = { ...SKLAD_VYCHOZI, ...(n.data() || {}) };
  } catch (err) { zprava($('#sMsgTop'), chyba(err), 'err'); return; }
  predikce(); zasoby(); prijemkyTab(); pohybyTab(); navrh(); nastaveni();
}
export async function obnov() { if (root) await nacti(); }

function prepni(r) {
  rezim = r;
  root.querySelectorAll('[data-r]').forEach(b => { const on = b.dataset.r === r; b.setAttribute('aria-pressed', on); b.className = 'btn small' + (on ? '' : ' ghost'); });
  for (const v of ['zasoby', 'navrh', 'prijemky', 'pohyby', 'nastaveni']) $('#v-' + v).hidden = v !== r;
  $('#sDet').hidden = true;
}

// ---------- predikce ----------
// Poptávka = výdeje na faktury + historie prodejů − storna. Odhad denní spotřeby kombinuje:
//  • sezónu: spotřebu ve stejném období loni (zpracování půdy je silně sezónní, jaro a podzim),
//  • trend: posledních 90 dní, a celoroční průměr.
// Pojistná zásoba = z(úroveň služby) · σ denní spotřeby · √lhůta. Bod objednání = spotřeba za lhůtu + pojistná zásoba + nedodané objednávky.
// Doporučené množství doplní zásobu na lhůtu + dobu pokrytí, zaokrouhlí na balení a min. odběr dodavatele.
function predikce() {
  const dnesMs = new Date(dnes() + 'T12:00:00').getTime();
  const poptavka = {};
  for (const m of pohyby) {
    if (!m.productId) continue;
    const q = m.typ === 'vydej' || m.typ === 'historie' ? Math.abs(m.mnozstvi) : m.typ === 'storno' && m.dokladTyp === 'faktura' ? -Math.abs(m.mnozstvi) : 0;
    if (!q) continue;
    const t = new Date(m.datum + 'T12:00:00').getTime(), den = Math.round((dnesMs - t) / DEN);
    if (den < 0 || den > 730) continue;
    (poptavka[m.productId] ||= []).push({ den, q });
  }
  const rez = {}, obj = {};
  for (const o of objednavky.filter(x => OTEVRENE.includes(x.status))) for (const p of o.polozky || []) if (p.productId) rez[p.productId] = (rez[p.productId] || 0) + zbyva(p);
  for (const o of od.filter(x => ['odeslana', 'potvrzena', 'castecne'].includes(x.status))) for (const p of o.polozky || []) if (p.productId) obj[p.productId] = (obj[p.productId] || 0) + Math.max(0, (Number(p.mnozstvi) || 0) - (Number(p.prijato) || 0));
  const prvni = Math.max(...pohyby.filter(m => m.typ === 'vydej' || m.typ === 'historie').map(m => Math.round((dnesMs - new Date(m.datum + 'T12:00:00').getTime()) / DEN)), 0);
  const z = Z[nast.servis] ?? 1.65;
  pred = {};
  for (const p of produkty) {
    const a = adm[p.id] || {}, d = poptavka[p.id] || [];
    const lt = Number(a.lhutaDni) || Number(nast.lhuta) || 21, pokryti = Number(nast.pokryti) || 60;
    const suma = (od0, do0) => d.filter(x => x.den >= od0 && x.den < do0).reduce((s, x) => s + x.q, 0);
    const historieDni = Math.max(prvni, 1);
    const okno90 = Math.min(90, historieDni), okno365 = Math.min(365, historieDni);
    const r90 = suma(0, okno90) / okno90, r365 = suma(0, okno365) / okno365;
    const horizont = lt + pokryti;
    let rate, metoda;
    if (historieDni >= 365) {
      // loni ve stejném období: dny 365−horizont … 365 zpět
      const sezona = suma(365 - horizont, 365) / horizont;
      rate = 0.5 * sezona + 0.3 * r90 + 0.2 * r365; metoda = 'sezóna + trend';
    } else { rate = 0.7 * r90 + 0.3 * r365; metoda = historieDni < 30 ? 'málo dat' : 'trend'; }
    rate = Math.max(0, rate);
    // směrodatná odchylka týdenní spotřeby za posledních 26 týdnů (nebo co je k dispozici)
    const tydnu = Math.max(1, Math.min(26, Math.floor(historieDni / 7)));
    const tyd = Array.from({ length: tydnu }, (_, i) => suma(i * 7, i * 7 + 7));
    const avg = tyd.reduce((s, x) => s + x, 0) / tydnu;
    const sigmaD = Math.sqrt(tyd.reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, tydnu - 1)) / Math.sqrt(7);
    const pojistna = z * sigmaD * Math.sqrt(lt);
    const skladem = Number(a.skladem) || 0, rezervovano = rez[p.id] || 0, objednano = obj[p.id] || 0;
    const minimum = Number(a.minZasoba) || 0;
    const bod = Math.max(rate * lt + pojistna, minimum) + rezervovano;
    const pozice = skladem + objednano;
    let doporuceno = 0;
    if (pozice < bod - 1e-9 || (rate === 0 && minimum && pozice < minimum + rezervovano) || pozice < rezervovano) {
      doporuceno = Math.max(0, rate * horizont + pojistna + rezervovano + (rate ? 0 : minimum) - pozice, minimum + rezervovano - pozice, rezervovano - pozice);
      const bal = Math.max(1, Number(p.baleni) || 1), minOd = Math.max(0, Number(a.minObjednavka) || 0);
      doporuceno = Math.ceil(Math.max(doporuceno, minOd) / bal) * bal;
    }
    const volne = skladem - rezervovano;
    const vydrzi = rate > 0 ? Math.max(0, volne) / rate : null;
    const objednatZa = rate > 0 ? Math.floor((pozice - bod) / rate) : null;
    let stav = 'ok';
    if (doporuceno > 0) stav = 'hned';
    else if (objednatZa != null && objednatZa <= 14) stav = 'brzy';
    pred[p.id] = { skladem, rezervovano, objednano, rate, lt, pojistna, bod, doporuceno, vydrzi, objednatZa, stav, metoda, prodej365: suma(0, 365), minimum };
  }
}

const STAV_Z = {
  hned: '<span class="badge" style="color:var(--err)">objednat</span>',
  brzy: '<span class="badge wait">objednat brzy</span>',
  ok: '<span class="badge ok">v pořádku</span>'
};
const vydrziTxt = x => x.vydrzi == null ? '–' : x.vydrzi > 365 ? 'přes rok' : Math.round(x.vydrzi) + ' dní';

function zasoby() {
  const f = $('#zF').value, q = norm($('#zQ').value);
  let hodnota = 0, kusy = 0, kObj = 0, chybi = 0;
  for (const p of produkty) {
    const x = pred[p.id], a = adm[p.id] || {};
    if (x.skladem > 0) { hodnota += x.skladem * (Number(a.prumerNakup ?? a.nakupniCena) || 0); kusy++; }
    if (x.doporuceno > 0) kObj++;
    if (x.rezervovano > x.skladem) chybi++;
  }
  $('#sk1').textContent = kc(r2(hodnota)); $('#sk2').textContent = kusy; $('#sk3').textContent = kObj; $('#sk4').textContent = chybi;
  const rows = produkty.filter(p => {
    const x = pred[p.id];
    if (f === 'objednat' && x.stav === 'ok') return false;
    if (f === 'skladem' && !(x.skladem > 0)) return false;
    if (f === 'nula' && x.skladem > 0) return false;
    if (f === 'pohyb' && !(x.prodej365 > 0)) return false;
    return !q || norm([p.kod, p.skladoveCislo, p.nazev, adm[p.id]?.dodavatel, adm[p.id]?.umisteni].join(' ')).includes(q);
  }).sort((a, b) => ({ hned: 0, brzy: 1, ok: 2 }[pred[a.id].stav] - { hned: 0, brzy: 1, ok: 2 }[pred[b.id].stav]));
  $('#zPrazdne').hidden = rows.length > 0;
  $('#zTab').innerHTML = rows.map(p => {
    const x = pred[p.id], a = adm[p.id] || {};
    return `<tr data-id="${esc(p.id)}" tabindex="0"><td><b>${esc(p.kod)}</b> ${esc(p.nazev)}<br><small class="muted">${p.skladoveCislo ? 'FIMAS ' + esc(p.skladoveCislo) : ''}${a.umisteni ? ' · ' + esc(a.umisteni) : ''}${a.dodavatel ? ' · ' + esc(a.dodavatel) : ''}</small></td>
      <td class="r"${x.skladem < 0 ? ' style="color:var(--err)"' : ''}><b>${mn(x.skladem)}</b></td><td class="r">${x.rezervovano ? mn(x.rezervovano) : ''}</td><td class="r">${x.objednano ? mn(x.objednano) : ''}</td>
      <td class="r">${x.rate ? mn(r2(x.rate * 30)) : ''}</td><td class="r">${vydrziTxt(x)}</td><td class="r">${x.doporuceno ? '<b>' + mn(x.doporuceno) + '</b>' : ''}</td>
      <td>${STAV_Z[x.stav]}${x.stav === 'brzy' && x.objednatZa != null ? `<br><small class="muted">do ${esc(czDatum(zaDni(Math.max(0, x.objednatZa))))}</small>` : ''}</td></tr>`;
  }).join('');
}

// ---------- karta skladu dílu (inventura, minimum, lhůta, umístění) ----------
function karta(id) {
  const p = produkty.find(x => x.id === id), a = adm[id] || {}, x = pred[id];
  const det = $('#sDet'); det.hidden = false;
  const jeho = pohyby.filter(m => m.productId === id).slice(0, 30);
  det.innerHTML = `<div class="row" style="justify-content:space-between"><h2>${esc(p.kod)} ${esc(p.nazev)}</h2><button class="btn ghost small" type="button" id="kZav">Zavřít</button></div>
    <div class="kpis" style="margin:0">
      <div class="kpi"><b>${mn(x.skladem)}</b><span>skladem ${esc(p.jednotka || 'ks')}</span></div>
      <div class="kpi"><b>${mn(x.skladem - x.rezervovano)}</b><span>volně (po rezervacích)</span></div>
      <div class="kpi"><b>${mn(r2(x.rate * 30))}</b><span>odhad spotřeby za měsíc (${esc(x.metoda)})</span></div>
      <div class="kpi"><b>${mn(Math.ceil(x.bod))}</b><span>bod objednání (vč. pojistné zásoby ${mn(Math.ceil(x.pojistna))})</span></div>
    </div>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div><label for="kSk">Inventura: skutečný stav</label><input id="kSk" type="number" step="1" value="${esc(x.skladem)}"></div>
      <div><label for="kMin">Minimální zásoba</label><input id="kMin" type="number" min="0" step="1" value="${esc(a.minZasoba ?? '')}" placeholder="0"></div>
      <div><label for="kLt">Dodací lhůta dodavatele (dní)</label><input id="kLt" type="number" min="1" step="1" value="${esc(a.lhutaDni ?? '')}" placeholder="${esc(nast.lhuta)}"></div>
      <div><label for="kMo">Min. objednávka u dodavatele</label><input id="kMo" type="number" min="0" step="1" value="${esc(a.minObjednavka ?? '')}" placeholder="0"></div>
      <div style="grid-column:span 2"><label for="kUm">Umístění ve skladu</label><input id="kUm" value="${esc(a.umisteni || '')}" placeholder="např. regál B, police 3"></div>
      <div style="grid-column:span 2"><label for="kPoz">Poznámka k inventuře</label><input id="kPoz" placeholder="důvod rozdílu"></div>
    </div>
    <div class="msg" role="status" id="kMsg"></div>
    <div class="row"><button class="btn" type="button" id="kOk">Uložit</button><span class="muted">Nákup: průměr ${a.prumerNakup != null ? kc2(a.prumerNakup) + ' Kč' : '–'}, poslední ${a.posledniNakup != null ? kc2(a.posledniNakup) + ' Kč' : '–'}${a.nakupniCena != null ? `, v kartě produktu ${kc2(a.nakupniCena)} Kč` : ''}</span></div>
    <h3>Poslední pohyby</h3>
    ${jeho.length ? `<div class="scroll"><table><thead><tr><th>Datum</th><th>Typ</th><th class="r">Množství</th><th>Doklad</th></tr></thead><tbody>${jeho.map(m => `<tr style="cursor:default"><td>${esc(czDatum(m.datum))}</td><td>${esc(TYPY_POHYBU[m.typ] || m.typ)}</td><td class="r">${m.mnozstvi > 0 && m.typ !== 'historie' ? '+' : ''}${mn(m.mnozstvi)}</td><td>${esc(m.doklad || '')}${m.odberatel ? ' · ' + esc(m.odberatel) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted" style="margin:0">Zatím žádné pohyby.</p>'}`;
  det.querySelector('#kZav').onclick = () => { det.hidden = true; };
  det.querySelector('#kOk').onclick = async e => {
    const nov = cislo($('#kSk').value), rozdil = nov == null ? 0 : r2(nov - x.skladem);
    const data = { minZasoba: cislo($('#kMin').value), lhutaDni: cislo($('#kLt').value), minObjednavka: cislo($('#kMo').value), umisteni: $('#kUm').value.trim(), updatedAt: serverTimestamp() };
    e.target.disabled = true;
    try {
      await runTransaction(db, async tx => {
        const ref = doc(db, 'productAdmin', id), cur = Number((await tx.get(ref)).data()?.skladem) || 0;
        if (rozdil) {
          const d2 = r2(nov - cur);
          data.skladem = nov;
          tx.set(doc(collection(db, 'stockMoves')), { datum: dnes(), typ: 'inventura', productId: id, kod: p.kod, nazev: p.nazev, mnozstvi: d2, cena: Number(a.prumerNakup ?? a.nakupniCena) || 0, doklad: 'inventura', dokladTyp: 'inventura', poznamka: $('#kPoz').value.trim(), ts: serverTimestamp() });
          tx.set(doc(db, 'products', id), { naSklade: nov > 0 }, { merge: true });
        }
        tx.set(ref, data, { merge: true });
      });
      await nacti(); karta(id); zprava($('#kMsg'), rozdil ? `Uloženo, inventurní rozdíl ${rozdil > 0 ? '+' : ''}${mn(rozdil)} zapsán do pohybů.` : 'Uloženo.', 'ok');
    } catch (err) { zprava($('#kMsg'), chyba(err), 'err'); e.target.disabled = false; }
  };
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- návrh objednávek dodavatelům ----------
function navrh() {
  const el = $('#v-navrh');
  const rows = produkty.filter(p => pred[p.id].stav !== 'ok');
  const skup = {};
  for (const p of rows) (skup[adm[p.id]?.dodavatel || ''] ||= []).push(p);
  el.innerHTML = rows.length ? `<p class="muted" style="margin:0 0 12px">Návrh počítá s prodeji (včetně sezóny loni), nedodanými objednávkami zákazníků, zbožím už objednaným u dodavatele, dodací lhůtou a pojistnou zásobou pro ${esc(nast.servis)} % jistotu, že díl bude. Množství můžete upravit.</p>
    ${Object.entries(skup).map(([dn, ps], gi) => {
      const sup = dodavatele.find(d => norm(d.nazev) === norm(dn));
      return `<div class="card stack" style="margin-bottom:16px" data-g="${gi}"><div class="row" style="justify-content:space-between"><h3>${dn ? esc(dn) : 'Bez dodavatele v kartě produktu'}</h3>
        ${sup ? `<button class="btn small" type="button" data-od="${gi}" data-sup="${esc(sup.id)}">Vytvořit koncept objednávky</button>` : `<small class="muted">${dn ? 'Dodavatel není v adresáři dodavatelů, přidejte ho tam.' : 'Doplňte dodavatele v kartě produktu.'}</small>`}</div>
        <div class="scroll"><table><thead><tr><th>Díl</th><th class="r">Skladem</th><th class="r">Rezerv.</th><th class="r">Objednáno</th><th class="r">Spotřeba / měsíc</th><th>Stav</th><th class="r">Objednat</th></tr></thead><tbody>
        ${ps.map(p => { const x = pred[p.id]; return `<tr style="cursor:default"><td><b>${esc(p.kod)}</b> ${esc(p.nazev)}</td><td class="r">${mn(x.skladem)}</td><td class="r">${mn(x.rezervovano)}</td><td class="r">${mn(x.objednano)}</td><td class="r">${mn(r2(x.rate * 30))}</td>
          <td>${STAV_Z[x.stav]}</td><td class="r"><input data-pid="${esc(p.id)}" type="number" min="0" step="${Math.max(1, Number(p.baleni) || 1)}" value="${x.doporuceno || Math.max(1, Number(p.baleni) || 1)}" style="width:90px;min-height:38px" aria-label="Objednat"></td></tr>`; }).join('')}
        </tbody></table></div></div>`;
    }).join('')}<div class="msg" role="status" id="nMsg"></div>` : '<div class="card"><p class="muted" style="margin:0">Teď není potřeba nic objednávat. Návrh se plní s prodeji, nedodanými objednávkami a minimálními zásobami.</p></div>';
  el.querySelectorAll('[data-od]').forEach(b => b.onclick = () => vytvorOd(b, el.querySelector(`[data-g="${b.dataset.od}"]`), b.dataset.sup));
}

async function vytvorOd(btn, box, supId) {
  const d = dodavatele.find(x => x.id === supId);
  const pol = [...box.querySelectorAll('[data-pid]')].map(i => ({ p: produkty.find(x => x.id === i.dataset.pid), q: cislo(i.value) || 0 })).filter(x => x.q > 0)
    .map(({ p, q }) => ({ productId: p.id, kod: p.kod, nazev: p.nazev, kodDodavatele: adm[p.id]?.kodDodavatele || '', jednotka: p.jednotka || 'ks', mnozstvi: q, cena: Number(adm[p.id]?.posledniNakup ?? adm[p.id]?.nakupniCena) || 0 }));
  if (!pol.length) return zprava($('#nMsg'), 'Žádná položka s množstvím.', 'err');
  const pref = `OD${new Date().getFullYear()}-`;
  const cisloOd = pref + String(Math.max(0, ...od.map(o => String(o.cislo || '')).filter(c => c.startsWith(pref)).map(c => Number(c.slice(pref.length)) || 0)) + 1).padStart(3, '0');
  btn.disabled = true;
  try {
    const ref = doc(collection(db, 'supplierOrders'));
    const lt = Math.max(...pol.map(p => pred[p.productId]?.lt || nast.lhuta));
    await setDoc(ref, {
      cislo: cisloOd, supplierId: supId, datum: dnes(), termin: zaDni(lt), dodaciAdresa: localStorage.getItem('agrifim-dodaci-adresa') || '', poznamka: '',
      dodavatel: { nazev: d.nazev || '', ico: d.ico || '', dic: d.dic || '', ulice: d.ulice || '', mesto: d.mesto || '', psc: d.psc || '', kontakt: d.kontakt || '', email: d.email || '', telefon: d.telefon || '' },
      polozky: pol, celkem: r2(pol.reduce((s, p) => s + p.mnozstvi * p.cena, 0)), status: 'koncept', naskladneno: false, zNavrhu: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    od.push({ id: ref.id, cislo: cisloOd, status: 'koncept', polozky: pol });
    zprava($('#nMsg'), `Koncept ${cisloOd} pro ${d.nazev} vytvořen. Najdete ho v Objednávkách dodavatelům, zkontrolujte ho a odešlete.`, 'ok');
    document.dispatchEvent(new CustomEvent('od-zmena'));
  } catch (err) { zprava($('#nMsg'), chyba(err), 'err'); btn.disabled = false; }
}

// ---------- příjemky ----------
function prijemkyTab() {
  $('#pPrazdne').hidden = prijemky.length > 0;
  $('#pTab').innerHTML = prijemky.map(r => `<tr data-id="${esc(r.id)}" tabindex="0"><td><b>${esc(r.cislo)}</b>${r.supplierOrderCislo ? `<br><small class="muted">k objednávce ${esc(r.supplierOrderCislo)}</small>` : ''}</td><td>${esc(czDatum(r.datum))}</td>
    <td>${esc(r.dodavatel || '')}</td><td>${esc(r.dodaciList || '')}</td><td class="r">${(r.polozky || []).length}</td><td class="r">${kc(r.celkem || 0)}</td></tr>`).join('');
}

function prijemkaDetail(r) {
  const det = $('#sDet'); det.hidden = false;
  det.innerHTML = `<div class="row" style="justify-content:space-between"><h2>Příjemka ${esc(r.cislo)}</h2><button class="btn ghost small" type="button" id="rZav">Zavřít</button></div>
    <p style="margin:0">${esc(czDatum(r.datum))} · ${esc(r.dodavatel || 'bez dodavatele')}${r.dodaciList ? ' · dodací list ' + esc(r.dodaciList) : ''}${r.supplierOrderCislo ? ' · objednávka ' + esc(r.supplierOrderCislo) : ''}</p>
    <div class="scroll"><table><thead><tr><th>Díl</th><th class="r">Přijato</th><th class="r">Nákup/j.</th><th class="r">Celkem</th></tr></thead><tbody>
    ${(r.polozky || []).map(p => `<tr style="cursor:default"><td><b>${esc(p.kod)}</b> ${esc(p.nazev)}</td><td class="r">${mn(p.mnozstvi)} ${esc(p.jednotka || 'ks')}</td><td class="r">${kc2(p.cena)}</td><td class="r">${kc2(p.mnozstvi * p.cena)}</td></tr>`).join('')}
    </tbody></table></div>${r.poznamka ? `<p style="margin:0">${esc(r.poznamka)}</p>` : ''}`;
  det.querySelector('#rZav').onclick = () => { det.hidden = true; };
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function prijemkaZObjednavky(o) {
  prepni('prijemky');
  prijemkaForm({
    supplierOrderId: o.id, supplierOrderCislo: o.cislo, dodavatel: o.dodavatel?.nazev || '',
    polozky: (o.polozky || []).map((p, i) => ({ ...p, i, objednano: Number(p.mnozstvi) || 0, drive: Number(p.prijato) || 0, mnozstvi: Math.max(0, (Number(p.mnozstvi) || 0) - (Number(p.prijato) || 0)) }))
  });
}

let pf = null;
function prijemkaForm(r) {
  pf = { polozky: [], ...r };
  const det = $('#sDet'); det.hidden = false;
  det.innerHTML = `<div class="row" style="justify-content:space-between"><h2>Nová příjemka${r.supplierOrderCislo ? ' k objednávce ' + esc(r.supplierOrderCislo) : ''}</h2><button class="btn ghost small" type="button" id="fZav">Zavřít</button></div>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div><label for="fDat">Datum příjmu</label><input id="fDat" type="date" value="${dnes()}"></div>
      <div style="grid-column:span 2"><label for="fDod">Dodavatel</label><input id="fDod" list="fDodL" value="${esc(r.dodavatel || '')}"><datalist id="fDodL">${dodavatele.map(d => `<option value="${esc(d.nazev)}">`).join('')}</datalist></div>
      <div><label for="fDl">Číslo dodacího listu</label><input id="fDl"></div>
    </div>
    <div class="scroll"><table><thead><tr><th>Díl</th>${r.supplierOrderId ? '<th class="r">Objednáno</th><th class="r">Dříve přijato</th>' : ''}<th class="r">Přijato nyní</th><th class="r">Nákup/j. bez DPH</th><th></th></tr></thead><tbody id="fPol"></tbody></table></div>
    <div class="row">
      <div style="flex:1;min-width:240px"><label for="fAdd" class="sr">Přidat díl</label><input id="fAdd" list="fList" placeholder="Přidat díl: kód, číslo FIMAS nebo název…"><datalist id="fList">${produkty.map(p => `<option value="${esc(p.kod)} – ${esc(p.nazev)}">`).join('')}</datalist></div>
      <button class="btn ghost" type="button" id="fAddBtn">Přidat</button>
    </div>
    <div><label for="fPoz">Poznámka</label><input id="fPoz"></div>
    <div class="msg" role="status" id="fMsg"></div>
    <div class="row"><button class="btn" type="button" id="fOk">Naskladnit</button><span class="muted">Množství se přičte ke skladu, zapíše se pohyb a přepočítá průměrná nákupní cena.</span></div>`;
  const kresli = () => {
    $('#fPol').innerHTML = pf.polozky.length ? pf.polozky.map((p, i) => `<tr style="cursor:default"><td><b>${esc(p.kod)}</b> ${esc(p.nazev)}${p.productId ? '' : ' <small class="muted">(mimo katalog, sklad se nemění)</small>'}</td>
      ${r.supplierOrderId ? `<td class="r">${mn(p.objednano)}</td><td class="r">${mn(p.drive)}</td>` : ''}
      <td class="r"><input data-i="${i}" data-k="mnozstvi" type="number" min="0" step="1" value="${esc(p.mnozstvi)}" style="width:90px;min-height:38px" aria-label="Přijato nyní"></td>
      <td class="r"><input data-i="${i}" data-k="cena" type="number" min="0" step="0.01" value="${esc(p.cena ?? '')}" style="width:110px;min-height:38px" aria-label="Nákupní cena"></td>
      <td>${r.supplierOrderId ? '' : `<button class="btn ghost small" type="button" data-del="${i}" aria-label="Odebrat">✕</button>`}</td></tr>`).join('') : `<tr style="cursor:default"><td colspan="6" class="muted">Přidejte díly, které přišly.</td></tr>`;
    $('#fPol').querySelectorAll('input').forEach(inp => inp.onchange = () => { pf.polozky[inp.dataset.i][inp.dataset.k] = cislo(inp.value) ?? 0; });
    $('#fPol').querySelectorAll('[data-del]').forEach(b => b.onclick = () => { pf.polozky.splice(b.dataset.del, 1); kresli(); });
  };
  kresli();
  const pridat = () => {
    const v = $('#fAdd').value.trim(), kod = v.split(' – ')[0];
    const p = produkty.find(x => x.kod === kod) || produkty.find(x => norm(x.kod) === norm(v) || String(x.skladoveCislo || '') === v);
    if (!p) return zprava($('#fMsg'), 'Díl nenalezen v katalogu.', 'err');
    const x = pf.polozky.find(q => q.productId === p.id);
    if (x) x.mnozstvi = (Number(x.mnozstvi) || 0) + 1;
    else pf.polozky.push({ productId: p.id, kod: p.kod, nazev: p.nazev, jednotka: p.jednotka || 'ks', mnozstvi: 1, cena: Number(adm[p.id]?.posledniNakup ?? adm[p.id]?.nakupniCena) || 0 });
    $('#fAdd').value = ''; zprava($('#fMsg'), ''); kresli(); $('#fAdd').focus();
  };
  $('#fAddBtn').onclick = pridat;
  $('#fAdd').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pridat(); } });
  $('#fZav').onclick = () => { det.hidden = true; };
  $('#fOk').onclick = e => naskladnit(e.target);
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function naskladnit(btn) {
  const m = $('#fMsg');
  const pol = pf.polozky.filter(p => (Number(p.mnozstvi) || 0) > 0);
  if (!pol.length) return zprava(m, 'Zadejte přijaté množství aspoň u jedné položky.', 'err');
  const datum = $('#fDat').value || dnes(), dodavatel = $('#fDod').value.trim(), dl = $('#fDl').value.trim();
  btn.disabled = true;
  try {
    const rRef = doc(collection(db, 'stockReceipts'));
    const ids = [...new Set(pol.filter(p => p.productId).map(p => p.productId))];
    let cisloPr;
    await runTransaction(db, async tx => {
      const oRef = pf.supplierOrderId ? doc(db, 'supplierOrders', pf.supplierOrderId) : null;
      const ord = oRef ? (await tx.get(oRef)).data() : null;
      const stavy = await Promise.all(ids.map(id => tx.get(doc(db, 'productAdmin', id))));
      cisloPr = await dalsiCisloTx(tx, 'PR' + new Date().getFullYear() + '-');
      ids.forEach((id, k) => {
        const a = stavy[k].data() || {}, sk = Number(a.skladem) || 0;
        const q = pol.filter(p => p.productId === id).reduce((s, p) => s + Number(p.mnozstvi), 0);
        const hodnota = pol.filter(p => p.productId === id).reduce((s, p) => s + Number(p.mnozstvi) * (Number(p.cena) || 0), 0);
        const cenaJ = q ? hodnota / q : 0, stara = Number(a.prumerNakup ?? a.nakupniCena) || cenaJ;
        const prumer = sk > 0 ? r2((sk * stara + hodnota) / (sk + q)) : r2(cenaJ);
        tx.set(doc(db, 'productAdmin', id), { skladem: r2(sk + q), prumerNakup: prumer, ...(cenaJ ? { posledniNakup: r2(cenaJ) } : {}), updatedAt: serverTimestamp() }, { merge: true });
        tx.set(doc(db, 'products', id), { naSklade: sk + q > 0 }, { merge: true });
      });
      for (const p of pol) if (p.productId) tx.set(doc(collection(db, 'stockMoves')), { datum, typ: 'prijem', productId: p.productId, kod: p.kod, nazev: p.nazev, mnozstvi: Number(p.mnozstvi), cena: Number(p.cena) || 0, doklad: cisloPr, dokladTyp: 'prijemka', refId: rRef.id, dodavatel, ts: serverTimestamp() });
      tx.set(rRef, { cislo: cisloPr, datum, dodavatel, dodaciList: dl, supplierOrderId: pf.supplierOrderId || null, supplierOrderCislo: pf.supplierOrderCislo || null, poznamka: $('#fPoz').value.trim(),
        polozky: pol.map(p => ({ productId: p.productId || null, kod: p.kod || '', nazev: p.nazev || '', jednotka: p.jednotka || 'ks', mnozstvi: Number(p.mnozstvi), cena: Number(p.cena) || 0 })),
        celkem: r2(pol.reduce((s, p) => s + Number(p.mnozstvi) * (Number(p.cena) || 0), 0)), createdAt: serverTimestamp() });
      if (ord) {
        const op = (ord.polozky || []).map(p => ({ ...p }));
        for (const p of pol) if (p.i != null && op[p.i]) op[p.i].prijato = r2((Number(op[p.i].prijato) || 0) + Number(p.mnozstvi));
        const vse = op.every(p => (Number(p.prijato) || 0) >= (Number(p.mnozstvi) || 0));
        tx.set(oRef, { polozky: op, status: vse ? 'prijata' : 'castecne', naskladneno: vse, prijemky: [...(ord.prijemky || []), cisloPr], ...(vse ? { receivedAt: serverTimestamp() } : {}), updatedAt: serverTimestamp() }, { merge: true });
      }
    });
    await nacti();
    prijemkaDetail(prijemky.find(x => x.id === rRef.id) || { cislo: cisloPr, polozky: pol, datum, dodavatel });
    zprava($('#sMsgTop'), `Příjemka ${cisloPr} uložena, naskladněno ${pol.length} položek.`, 'ok');
    document.dispatchEvent(new CustomEvent('od-zmena'));
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}

// ---------- pohyby ----------
function pohybyTab() {
  const f = $('#hF').value, q = norm($('#hQ').value);
  const rows = pohyby.filter(m => (!f || m.typ === f) && (!q || norm([m.kod, m.nazev, m.doklad, m.odberatel, m.dodavatel, m.orderCislo].join(' ')).includes(q))).slice(0, 500);
  $('#hPrazdne').hidden = rows.length > 0;
  $('#hTab').innerHTML = rows.map(m => `<tr style="cursor:default"><td>${esc(czDatum(m.datum))}</td><td>${esc(TYPY_POHYBU[m.typ] || m.typ)}</td><td><b>${esc(m.kod)}</b> ${esc(m.nazev)}</td>
    <td class="r" style="color:${m.typ === 'historie' ? 'var(--soft)' : m.mnozstvi < 0 ? 'var(--err)' : 'var(--ok)'}">${m.mnozstvi > 0 && m.typ !== 'historie' ? '+' : ''}${mn(m.mnozstvi)}</td><td class="r">${m.cena ? kc2(m.cena) : ''}</td>
    <td>${esc(m.doklad || '')}${m.odberatel ? ` · ${esc(m.odberatel)}` : ''}${m.dodavatel ? ` · ${esc(m.dodavatel)}` : ''}${m.poznamka ? ` · ${esc(m.poznamka)}` : ''}</td></tr>`).join('');
}

// ---------- nastavení predikce a import historie prodejů ----------
function nastaveni() {
  const el = $('#v-nastaveni');
  el.innerHTML = `<div class="split">
    <div class="card stack"><h2>Nastavení predikce</h2>
      <div class="grid2">
        <div><label for="nLt">Výchozí dodací lhůta dodavatele (dní)</label><input id="nLt" type="number" min="1" value="${esc(nast.lhuta)}"></div>
        <div><label for="nPo">Objednávat zásobu na (dní)</label><input id="nPo" type="number" min="7" value="${esc(nast.pokryti)}"></div>
        <div><label for="nSe">Jistota, že díl bude skladem</label><select id="nSe">${Object.keys(Z).map(k => `<option value="${k}"${Number(k) === Number(nast.servis) ? ' selected' : ''}>${k} %</option>`).join('')}</select></div>
      </div>
      <div class="msg" role="status" id="nsMsg"></div>
      <button class="btn" type="button" id="nsOk">Uložit</button>
      <p class="muted" style="margin:0">Lhůtu jednotlivého dílu přepíšete v jeho skladové kartě (klik na díl v Zásobách). Vyšší jistota znamená větší pojistnou zásobu.</p></div>
    <div class="card stack"><h2>Import historie prodejů</h2>
      <p style="margin:0">Starší prodeje (např. z WinFASu) zpřesní predikci a sezónnost. Zásobu nemění. Soubor .xlsx nebo .csv se sloupci <b>kod</b> (kód AGRIFIM nebo číslo FIMAS), <b>datum</b> a <b>mnozstvi</b>, volitelně <b>odberatel</b>.</p>
      <input type="file" id="iSoubor" accept=".xlsx,.xls,.csv">
      <div class="msg" role="status" id="iMsg"></div>
      <p class="muted" style="margin:0">Importovaných řádků historie: ${pohyby.filter(m => m.typ === 'historie').length}</p></div>
  </div>`;
  el.querySelector('#nsOk').onclick = async () => {
    const d = { lhuta: cislo($('#nLt').value) || 21, pokryti: cislo($('#nPo').value) || 60, servis: Number($('#nSe').value) || 95 };
    try { await setDoc(doc(db, 'adminSettings', 'sklad'), d, { merge: true }); nast = d; predikce(); zasoby(); navrh(); zprava($('#nsMsg'), 'Uloženo, predikce přepočítána.', 'ok'); }
    catch (err) { zprava($('#nsMsg'), chyba(err), 'err'); }
  };
  el.querySelector('#iSoubor').onchange = e => importHistorie(e.target.files[0]);
}

async function importHistorie(file) {
  const m = $('#iMsg');
  if (!file) return;
  try {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    const klic = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [norm(k).replace(/[^a-z]/g, ''), v]));
    const dat = v => { if (v instanceof Date) return v.toISOString().slice(0, 10); const s = String(v).trim(); let x = s.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/); if (x) return `${x[3]}-${x[2].padStart(2, '0')}-${x[1].padStart(2, '0')}`; x = s.match(/^\d{4}-\d{2}-\d{2}/); return x ? x[0] : null; };
    let ok = 0, nenalezeno = new Set();
    const batch = [];
    for (const r0 of rows) {
      const r = klic(r0), kod = String(r.kod ?? r.cislo ?? '').trim(), q = cislo(r.mnozstvi ?? r.pocet), d = dat(r.datum);
      if (!kod || !q || !d) continue;
      const p = produkty.find(x => x.kod === kod || String(x.skladoveCislo || '') === kod || norm(x.kod) === norm(kod));
      if (!p) { nenalezeno.add(kod); continue; }
      batch.push({ datum: d, typ: 'historie', productId: p.id, kod: p.kod, nazev: p.nazev, mnozstvi: Math.abs(q), doklad: 'import ' + file.name, dokladTyp: 'import', odberatel: String(r.odberatel || ''), ts: serverTimestamp() });
      ok++;
    }
    if (!batch.length) return zprava(m, 'V souboru nejsou žádné použitelné řádky (kod, datum, mnozstvi).', 'err');
    const { writeBatch } = await import('./fb.js');
    for (let i = 0; i < batch.length; i += 400) { const b = writeBatch(db); batch.slice(i, i + 400).forEach(x => b.set(doc(collection(db, 'stockMoves')), x)); await b.commit(); }
    await nacti(); prepni('nastaveni');
    zprava($('#iMsg'), `Naimportováno ${ok} řádků historie.${nenalezeno.size ? ` Nenalezené kódy (${nenalezeno.size}): ${[...nenalezeno].slice(0, 15).join(', ')}` : ''}`, 'ok');
  } catch (err) { zprava(m, chyba(err), 'err'); }
}
