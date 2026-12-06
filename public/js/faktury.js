// Faktury agrifim.cz (jen admin): přehled, úhrady, úprava hlavičky, storno s vrácením na sklad, nastavení fakturace
// invoices/{id} = { cislo, vs, datumVystaveni, duzp, splatnost, formaUhrady, dodavatel{...}, odberatel{...}, cisloOdberatele, objednal,
//                   customerUid, orderId, orderCislo, davka, vystavil, kontaktEmail, text, poznamka, polozky[...], zaklad, dph, celkem,
//                   zaokrouhleni, kUhrade, zaplaceno, zaplacenoDne, status: vystavena|zaplacena|storno, createdAt, updatedAt }
import { db, esc, chyba, doc, getDoc, setDoc, collection, getDocs, serverTimestamp, runTransaction } from './fb.js';
import {
  FAKTURACE_VYCHOZI, FORMY_UHRADY, KONTAKT_EMAIL, nastaveniFakturace, spocitej, iban, tiskFaktury,
  dnes, czDatum, r2, cislo, kc2, norm
} from './doklady.js';
import { zbyva } from './objednavky.js';

export const STAVY_F = {
  vystavena: '<span class="badge wait">neuhrazená</span>',
  zaplacena: '<span class="badge ok">uhrazená</span>',
  storno: '<span class="badge no">storno</span>'
};
let root, fa = [], akt = null, nast = null;
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { if (el) { el.className = 'msg ' + typ; el.textContent = t; } };
const poSplatnosti = f => f.status === 'vystavena' && f.splatnost < dnes();

export async function initFaktury(el, otevritId) {
  root = el;
  root.innerHTML = `
    <div class="kpis">
      <div class="kpi"><b id="fkPoc">–</b><span>faktur letos</span></div>
      <div class="kpi"><b id="fkFak">–</b><span>vyfakturováno letos bez DPH</span></div>
      <div class="kpi"><b id="fkNeu">–</b><span>neuhrazeno s DPH</span></div>
      <div class="kpi"><b id="fkPo">–</b><span>po splatnosti</span></div>
    </div>
    <div class="row" style="margin-bottom:14px">
      <div><label for="fF" class="sr">Stav</label><select id="fF"><option value="">Všechny faktury</option><option value="vystavena">Neuhrazené</option><option value="po">Po splatnosti</option><option value="zaplacena">Uhrazené</option><option value="storno">Storno</option></select></div>
      <div style="flex:1;min-width:200px"><label for="fQ" class="sr">Hledat</label><input id="fQ" type="search" placeholder="Hledat číslo faktury, VS, odběratele nebo objednávku"></div>
      <button class="btn ghost" id="fNast" type="button">Nastavení fakturace</button>
    </div>
    <div class="msg" id="fMsgTop" style="margin-bottom:14px"></div>
    <div class="card scroll"><table><thead><tr><th>Číslo</th><th>Odběratel</th><th>Vystavena</th><th>Splatnost</th><th class="r">K úhradě</th><th>Stav</th></tr></thead><tbody id="fTab"></tbody></table>
    <p class="muted" id="fPrazdne" hidden>Zatím žádné faktury. Vystavují se z objednávky tlačítkem „Vyfakturovat dodávku“.</p></div>
    <div class="card stack" id="fDet" style="margin-top:20px" hidden></div>`;
  $('#fF').onchange = tabulka; $('#fQ').oninput = tabulka;
  $('#fNast').onclick = nastaveni;
  $('#fTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) detail(tr.dataset.id); });
  $('#fTab').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') detail(tr.dataset.id); });
  await nacti();
  if (otevritId) detail(otevritId);
}

async function nacti() {
  try {
    const [f, s] = await Promise.all([getDocs(collection(db, 'invoices')), nastaveniFakturace()]);
    fa = f.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => String(y.cislo).localeCompare(String(x.cislo), 'cs', { numeric: true }));
    nast = s;
  } catch (err) { zprava($('#fMsgTop'), chyba(err), 'err'); return; }
  tabulka();
}
export async function obnov(otevritId) { if (!root) return; await nacti(); if (otevritId) detail(otevritId); }
export function otevri(id) { if (root) detail(id); }

function tabulka() {
  const f = $('#fF').value, q = norm($('#fQ').value), rok = String(new Date().getFullYear());
  const platne = fa.filter(x => x.status !== 'storno'), letos = platne.filter(x => String(x.datumVystaveni).startsWith(rok));
  const neu = platne.filter(x => x.status === 'vystavena');
  $('#fkPoc').textContent = letos.length;
  $('#fkFak').textContent = kc2(letos.reduce((s, x) => s + (x.zaklad || 0), 0)) + ' Kč';
  $('#fkNeu').textContent = kc2(neu.reduce((s, x) => s + (x.kUhrade || 0) - (x.zaplaceno || 0), 0)) + ' Kč';
  $('#fkPo').textContent = neu.filter(poSplatnosti).length;
  const rows = fa.filter(x => (!f || (f === 'po' ? poSplatnosti(x) : x.status === f)) && (!q || norm([x.cislo, x.vs, x.odberatel?.firma, x.odberatel?.ico, x.orderCislo].join(' ')).includes(q)));
  $('#fPrazdne').hidden = rows.length > 0;
  $('#fTab').innerHTML = rows.map(x => `<tr data-id="${esc(x.id)}" tabindex="0" aria-selected="${x.id === akt?.id}"><td><b>${esc(x.cislo)}</b>${x.orderCislo ? `<br><small class="muted">obj. ${esc(x.orderCislo)}, dávka ${esc(x.davka || 1)}</small>` : ''}</td>
    <td>${esc(x.odberatel?.firma || '')}</td><td>${esc(czDatum(x.datumVystaveni))}</td><td>${esc(czDatum(x.splatnost))}${poSplatnosti(x) ? ' <span class="badge wait">po splatnosti</span>' : ''}</td>
    <td class="r" style="white-space:nowrap">${kc2(x.kUhrade)} Kč</td><td>${STAVY_F[x.status] || ''}</td></tr>`).join('');
}

function detail(id) {
  const f = fa.find(x => x.id === id); if (!f) return;
  akt = f; tabulka();
  const det = $('#fDet'); det.hidden = false;
  const o = f.odberatel || {}, zbyvaUhradit = r2((f.kUhrade || 0) - (f.zaplaceno || 0));
  const dnyPo = f.zaplacenoDne && f.splatnost ? Math.round((new Date(f.zaplacenoDne) - new Date(f.splatnost)) / 864e5) : null;
  det.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>Faktura ${esc(f.cislo)} ${STAVY_F[f.status] || ''}</h2><button class="btn ghost small" type="button" id="dZav">Zavřít</button></div>
    <dl class="info">
      <dt>Odběratel</dt><dd><b>${esc(o.firma)}</b>${o.ico ? ', IČO ' + esc(o.ico) : ''}${o.dic ? ', DIČ ' + esc(o.dic) : ''}<br>${esc([o.ulice, [o.psc, o.mesto].filter(Boolean).join(' ')].filter(Boolean).join(', '))}</dd>
      <dt>Objednávka</dt><dd>${esc(f.orderCislo || '–')}${f.davka ? `, dávka ${esc(f.davka)}` : ''}${f.objednal ? ` · objednal ${esc(f.objednal)}` : ''}</dd>
      <dt>Data</dt><dd>vystavena ${esc(czDatum(f.datumVystaveni))} · DUZP ${esc(czDatum(f.duzp))} · splatnost <b>${esc(czDatum(f.splatnost))}</b></dd>
      <dt>Úhrada</dt><dd>${esc(f.formaUhrady)} · VS ${esc(f.vs)}</dd>
      <dt>Částky</dt><dd>základ ${kc2(f.zaklad)} Kč · DPH ${kc2(f.dph)} Kč · <b>k úhradě ${kc2(f.kUhrade)} Kč</b></dd>
      <dt>Zaplaceno</dt><dd>${kc2(f.zaplaceno || 0)} Kč${f.zaplacenoDne ? ` dne ${esc(czDatum(f.zaplacenoDne))}${dnyPo > 0 ? ` <span class="badge wait">${dnyPo} dní po splatnosti</span>` : ' <span class="badge ok">včas</span>'}` : ''}</dd>
    </dl>
    <div class="scroll"><table><thead><tr><th>Číslo</th><th>Název</th><th class="r">Množství</th><th class="r">Cena/MJ</th><th class="r">Bez DPH</th></tr></thead><tbody>
    ${(f.polozky || []).map(p => `<tr style="cursor:default"><td>${esc(p.cislo || p.kod)}</td><td>${esc(p.nazev)}${Number(p.sleva) ? ` <small class="muted">(sleva ${kc2(p.sleva)} %)</small>` : ''}</td><td class="r">${esc(p.mnozstvi)} ${esc(p.jednotka || 'ks')}</td><td class="r">${kc2(p.cena)}</td><td class="r">${kc2(p.mnozstvi * p.cena)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="row">
      <button class="btn" type="button" id="dTisk">Tisk / PDF</button>
      <button class="btn ghost" type="button" id="dMail">E-mail odběrateli</button>
      ${f.status === 'vystavena' ? `<button class="btn ghost" type="button" id="dUhr">Zapsat úhradu</button>` : ''}
      ${f.status === 'zaplacena' ? `<button class="btn ghost" type="button" id="dNeu">Vrátit na neuhrazenou</button>` : ''}
      ${f.status !== 'storno' ? `<button class="btn ghost" type="button" id="dEdit">Upravit údaje</button><button class="btn ghost" type="button" id="dSto">Stornovat</button>` : ''}
    </div>
    <div id="dForm"></div>
    <div class="msg" role="status" id="dMsg"></div>
    <p class="muted" style="margin:0">Položky a částky vystavené faktury se nemění. Při chybě fakturu stornujte (zboží se vrátí na sklad a do nedodaných v objednávce) a vystavte novou. Odeslanou a zaúčtovanou fakturu opravte v účetnictví opravným daňovým dokladem.</p>`;
  const on = (s, fn) => { const b = det.querySelector(s); if (b) b.onclick = fn; };
  on('#dZav', () => { det.hidden = true; akt = null; tabulka(); });
  on('#dTisk', () => tiskFaktury(f));
  on('#dMail', () => mail(f));
  on('#dUhr', () => uhradaForm(f, zbyvaUhradit));
  on('#dNeu', () => uloz(f, { status: 'vystavena', zaplaceno: 0, zaplacenoDne: null }, 'Vráceno na neuhrazenou.'));
  on('#dEdit', () => editForm(f));
  on('#dSto', e => storno(e.target, f));
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function uloz(f, zmena, txt) {
  try {
    await setDoc(doc(db, 'invoices', f.id), { ...zmena, updatedAt: serverTimestamp() }, { merge: true });
    Object.assign(f, zmena); detail(f.id); zprava($('#dMsg'), txt, 'ok');
    document.dispatchEvent(new CustomEvent('faktura-zmenena', { detail: f.id }));
  } catch (err) { zprava($('#dMsg'), chyba(err), 'err'); }
}

function uhradaForm(f, zb) {
  $('#dForm').innerHTML = `<div class="grid2" style="grid-template-columns:repeat(3,minmax(0,1fr));align-items:end">
    <div><label for="uDat">Datum úhrady</label><input id="uDat" type="date" value="${dnes()}"></div>
    <div><label for="uCas">Uhrazená částka (Kč)</label><input id="uCas" type="number" step="0.01" value="${zb}"></div>
    <div><button class="btn" type="button" id="uOk">Uložit úhradu</button></div></div>`;
  $('#uOk').onclick = () => {
    const c = r2((f.zaplaceno || 0) + (cislo($('#uCas').value) || 0));
    uloz(f, { zaplaceno: c, zaplacenoDne: $('#uDat').value || dnes(), status: c >= r2(f.kUhrade) - 0.005 ? 'zaplacena' : 'vystavena' }, c >= f.kUhrade ? 'Faktura je uhrazená.' : 'Částečná úhrada zapsána.');
  };
}

function editForm(f) {
  const o = f.odberatel || {};
  const pole = [['firma', 'Odběratel', 2], ['ico', 'IČO'], ['dic', 'DIČ'], ['ulice', 'Ulice', 2], ['psc', 'PSČ'], ['mesto', 'Obec']];
  $('#dForm').innerHTML = `<div class="stack"><div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
    ${pole.map(([k, n, s]) => `<div${s ? ' style="grid-column:span 2"' : ''}><label for="x_${k}">${n}</label><input id="x_${k}" value="${esc(o[k] || '')}"></div>`).join('')}
    <div><label for="x_cod">Číslo odběratele</label><input id="x_cod" value="${esc(f.cisloOdberatele || '')}"></div>
    <div><label for="x_obj">Objednal</label><input id="x_obj" value="${esc(f.objednal || '')}"></div>
    <div><label for="x_vys">Datum vystavení</label><input id="x_vys" type="date" value="${esc(f.datumVystaveni)}"></div>
    <div><label for="x_duz">DUZP</label><input id="x_duz" type="date" value="${esc(f.duzp)}"></div>
    <div><label for="x_spl">Splatnost</label><input id="x_spl" type="date" value="${esc(f.splatnost)}"></div>
    <div><label for="x_for">Forma úhrady</label><select id="x_for">${FORMY_UHRADY.map(x => `<option${x === f.formaUhrady ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
    <div style="grid-column:span 2"><label for="x_vy">Fakturu vystavil</label><input id="x_vy" value="${esc(f.vystavil || '')}"></div>
    <div style="grid-column:1/-1"><label for="x_poz">Poznámka na faktuře</label><textarea id="x_poz">${esc(f.poznamka || '')}</textarea></div>
    <div style="grid-column:1/-1"><label for="x_txt">Text pod položkami</label><textarea id="x_txt" style="min-height:120px">${esc(f.text || '')}</textarea></div>
    </div><button class="btn" type="button" id="xOk">Uložit údaje faktury</button></div>`;
  $('#xOk').onclick = () => {
    const forma = $('#x_for').value, v = spocitej(f.polozky || [], forma);
    uloz(f, {
      odberatel: { ...o, ...Object.fromEntries(pole.map(([k]) => [k, $('#x_' + k).value.trim()])) }, cisloOdberatele: $('#x_cod').value.trim(), objednal: $('#x_obj').value.trim(),
      datumVystaveni: $('#x_vys').value, duzp: $('#x_duz').value, splatnost: $('#x_spl').value, formaUhrady: forma, vystavil: $('#x_vy').value.trim(),
      poznamka: $('#x_poz').value.trim(), text: $('#x_txt').value, zaokrouhleni: v.zaokrouhleni, kUhrade: v.kUhrade
    }, 'Údaje faktury uloženy.');
  };
}

async function storno(btn, f) {
  if (!confirm(`Stornovat fakturu ${f.cislo}?\n\nVydané díly se vrátí na sklad a v objednávce ${f.orderCislo || ''} se znovu objeví jako nedodané.`)) return;
  btn.disabled = true;
  try {
    const ids = [...new Set((f.polozky || []).filter(p => p.productId).map(p => p.productId))];
    await runTransaction(db, async tx => {
      const fRef = doc(db, 'invoices', f.id), oRef = f.orderId ? doc(db, 'orders', f.orderId) : null;
      const cur = (await tx.get(fRef)).data();
      if (cur?.status === 'storno') throw new Error('Faktura už je stornovaná.');
      const ord = oRef ? (await tx.get(oRef)).data() : null;
      const stavy = await Promise.all(ids.map(id => tx.get(doc(db, 'productAdmin', id))));
      ids.forEach((id, k) => {
        const q = f.polozky.filter(p => p.productId === id).reduce((a, p) => a + p.mnozstvi, 0), nov = r2((Number(stavy[k].data()?.skladem) || 0) + q);
        tx.set(doc(db, 'productAdmin', id), { skladem: nov, updatedAt: serverTimestamp() }, { merge: true });
        tx.set(doc(db, 'products', id), { naSklade: nov > 0 }, { merge: true });
      });
      for (const p of f.polozky || []) if (p.productId) tx.set(doc(collection(db, 'stockMoves')), { datum: dnes(), typ: 'storno', productId: p.productId, kod: p.kod, nazev: p.nazev, mnozstvi: p.mnozstvi, cena: p.cena, doklad: f.cislo, dokladTyp: 'faktura', refId: f.id, poznamka: 'storno faktury', ts: serverTimestamp() });
      if (ord) {
        const pol = (ord.polozky || []).map(p => ({ ...p }));
        for (const fp of f.polozky || []) {
          const x = pol.find(p => (fp.productId ? p.productId === fp.productId : p.nazev === fp.nazev) && (Number(p.dodano) || 0) >= fp.mnozstvi) || pol.find(p => fp.productId ? p.productId === fp.productId : p.nazev === fp.nazev);
          if (x) x.dodano = Math.max(0, r2((Number(x.dodano) || 0) - fp.mnozstvi));
        }
        const dod = pol.reduce((s, p) => s + (Number(p.dodano) || 0), 0);
        const status = !dod ? 'potvrzena' : pol.every(p => zbyva(p) === 0) ? 'vyrizena' : 'castecne';
        tx.set(oRef, { polozky: pol, status, faktury: (ord.faktury || []).map(x => x.id === f.id ? { ...x, storno: true } : x), updatedAt: serverTimestamp() }, { merge: true });
      }
      tx.set(fRef, { status: 'storno', stornoDne: dnes(), updatedAt: serverTimestamp() }, { merge: true });
    });
    f.status = 'storno'; detail(f.id); zprava($('#dMsg'), 'Faktura stornována, díly vráceny na sklad.', 'ok');
    document.dispatchEvent(new CustomEvent('faktura-zmenena', { detail: f.id }));
  } catch (err) { zprava($('#dMsg'), chyba(err), 'err'); btn.disabled = false; }
}

function mail(f) {
  const o = f.odberatel || {};
  const text = `Dobrý den,\n\nv příloze posíláme fakturu ${f.cislo}${f.orderCislo ? ` k objednávce ${f.orderCislo}` : ''}.\n\n` +
    `Částka k úhradě: ${kc2(r2(f.kUhrade - (f.zaplaceno || 0)))} Kč\nSplatnost: ${czDatum(f.splatnost)}\nVariabilní symbol: ${f.vs}\n` +
    `${f.formaUhrady === 'platebním příkazem' ? `Číslo účtu: ${f.dodavatel?.ucet} (${f.dodavatel?.banka})\n` : ''}\nDěkujeme a jsme s pozdravem\nAGRIFIM – FIMAS s.r.o.\n${f.kontaktEmail || KONTAKT_EMAIL}`;
  location.href = `mailto:${encodeURIComponent(o.email || '')}?subject=${encodeURIComponent('Faktura ' + f.cislo + ' – AGRIFIM')}&body=${encodeURIComponent(text)}`;
}

function nastaveni() {
  akt = null; tabulka();
  const det = $('#fDet'); det.hidden = false; const s = nast;
  const ukazka = s.rada + String(Number(s.dalsi) || 1).padStart(Number(s.delkaCisla) || 5, '0');
  det.innerHTML = `<div class="row" style="justify-content:space-between"><h2>Nastavení fakturace</h2><button class="btn ghost small" type="button" id="sZav">Zavřít</button></div>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div><label for="s_rada">Číselná řada (předpona)</label><input id="s_rada" value="${esc(s.rada)}"></div>
      <div><label for="s_delkaCisla">Počet číslic pořadí</label><input id="s_delkaCisla" type="number" min="3" max="7" value="${esc(s.delkaCisla)}"></div>
      <div><label for="s_dalsi">Další pořadové číslo</label><input id="s_dalsi" type="number" min="1" value="${esc(s.dalsi)}"></div>
      <div><label>Příští faktura</label><p style="margin:10px 0 0"><b id="sUk">${esc(ukazka)}</b></p></div>
      <div><label for="s_splatnost">Splatnost (dní)</label><input id="s_splatnost" type="number" min="0" value="${esc(s.splatnost)}"></div>
      <div><label for="s_sazba">Sazba DPH (%)</label><input id="s_sazba" type="number" min="0" value="${esc(s.sazba)}"></div>
      <div><label for="s_formaUhrady">Výchozí forma úhrady</label><select id="s_formaUhrady">${FORMY_UHRADY.map(x => `<option${x === s.formaUhrady ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
      <div><label for="s_vystavil">Fakturu vystavil</label><input id="s_vystavil" value="${esc(s.vystavil)}"></div>
      <div><label for="s_ucet">Číslo účtu</label><input id="s_ucet" value="${esc(s.ucet)}"></div>
      <div><label for="s_banka">Banka</label><input id="s_banka" value="${esc(s.banka)}"></div>
      <div><label for="s_swift">SWIFT</label><input id="s_swift" value="${esc(s.swift)}"></div>
      <div><label>IBAN (pro QR platbu)</label><p style="margin:10px 0 0" id="sIban">${esc(iban(s.ucet) || 'neplatné číslo účtu')}</p></div>
      <div style="grid-column:1/-1"><label for="s_text">Text pod položkami faktury</label><textarea id="s_text" style="min-height:120px">${esc(s.text)}</textarea></div>
    </div>
    <div class="msg" role="status" id="sMsg"></div>
    <div class="row"><button class="btn" type="button" id="sOk">Uložit nastavení</button><button class="btn ghost" type="button" id="sVych">Vrátit text na výchozí</button></div>
    <p class="muted" style="margin:0">Variabilní symbol = číslice z čísla faktury. Řadu zvolte tak, aby se nepotkala s fakturami z WinFASu (tam běží řada ${new Date().getFullYear()}-2xxxxx).</p>`;
  const uk = () => { $('#sUk').textContent = $('#s_rada').value + String(cislo($('#s_dalsi').value) || 1).padStart(cislo($('#s_delkaCisla').value) || 5, '0'); $('#sIban').textContent = iban($('#s_ucet').value) || 'neplatné číslo účtu'; };
  ['#s_rada', '#s_dalsi', '#s_delkaCisla', '#s_ucet'].forEach(x => $(x).oninput = uk);
  $('#sZav').onclick = () => { det.hidden = true; };
  $('#sVych').onclick = () => { $('#s_text').value = FAKTURACE_VYCHOZI.text; };
  $('#sOk').onclick = async () => {
    const d = Object.fromEntries(['rada', 'vystavil', 'ucet', 'banka', 'swift', 'formaUhrady', 'text'].map(k => [k, $('#s_' + k).value.trim()]));
    for (const k of ['delkaCisla', 'dalsi', 'splatnost', 'sazba']) d[k] = cislo($('#s_' + k).value) ?? FAKTURACE_VYCHOZI[k];
    if (!iban(d.ucet)) return zprava($('#sMsg'), 'Číslo účtu nemá tvar „123456789/0600“ (případně s předčíslím).', 'err');
    if (fa.some(f => f.cislo === d.rada + String(d.dalsi).padStart(d.delkaCisla, '0'))) return zprava($('#sMsg'), 'Faktura s tímto číslem už existuje. Zvyšte další pořadové číslo.', 'err');
    try { await setDoc(doc(db, 'adminSettings', 'fakturace'), { ...d, updatedAt: serverTimestamp() }, { merge: true }); nast = { ...nast, ...d }; zprava($('#sMsg'), 'Uloženo.', 'ok'); }
    catch (err) { zprava($('#sMsg'), chyba(err), 'err'); }
  };
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
