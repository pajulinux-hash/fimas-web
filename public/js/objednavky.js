// Objednávky zákazníků agrifim.cz (jen admin): zakládání, editace, nedodané položky a fakturace dodávek s odpisem ze skladu
// orders/{id} = { cislo: O{rok}-0001, uid|null, zakaznik{firma,ico,dic,ulice,mesto,psc,jmeno,email,telefon,priceGroup},
//                 cisloOdberatele, objednal, datum, termin, zdroj, offerId, offerCislo, doprava, poznamka, poznamkaInterni,
//                 polozky[{productId|null, kod, skladoveCislo, nazev, jednotka, mnozstvi, cenaKatalog, sleva, cena, sazba, dodano}],
//                 totalBezDph, status: nova|potvrzena|castecne|vyrizena|storno, faktury[{id,cislo,davka}], createdAt, updatedAt }
// orderNotes/{id} = { text } – interní poznámka jen pro admina (objednávku si zákazník čte ve svém účtu)
// Vyfakturování dodávky v jedné transakci: číslo faktury, invoices/{id}, odpis productAdmin.skladem, stockMoves (výdej), dodáno v objednávce.
import {
  db, esc, kc, chyba, nazevKat,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp, runTransaction, increment
} from './fb.js';
import { sNahledem, nahled, fotkyProTisk, TISK_CSS, tiskFoto } from './nahledy.js';
// orderRequests/{id} = objednávka odeslaná zákazníkem z e-shopu (z nabídky nebo z nákupního seznamu), viz firestore.rules
import { nactiKatalog, platnaFix } from './nabidky.js';
import {
  FIRMA, KONTAKT_EMAIL, FORMY_UHRADY, nastaveniFakturace, dalsiCisloTx, spocitej, iban, tiskFaktury,
  dnes, zaDni, czDatum, r2, cislo, kc2, mn, norm
} from './doklady.js';

export const STAVY_O = {
  nova: '<span class="badge wait">nová</span>',
  potvrzena: '<span class="badge wait">potvrzená</span>',
  castecne: '<span class="badge wait">částečně dodaná</span>',
  vyrizena: '<span class="badge ok">vyřízená</span>',
  storno: '<span class="badge no">storno</span>'
};
const ZDROJE = { telefon: 'telefonicky', email: 'e-mailem', osobne: 'osobně', nabidka: 'z nabídky', eshop: 'e-shop' };
const DOPRAVA = { osobni: 'osobní odběr, sklad FIMAS Nové Veselí', prepravce: 'přepravcem (za cenu dopravy)' };
export const OTEVRENE = ['nova', 'potvrzena', 'castecne'];
export const zbyva = p => Math.max(0, r2((Number(p.mnozstvi) || 0) - (Number(p.dodano) || 0)));
const soucet = l => r2(l.reduce((s, p) => s + (Number(p.mnozstvi) || 0) * (Number(p.cena) || 0), 0));

let root, zak = [], produkty = [], ceniky = {}, adm = {}, karty = {}, obj = [], nabidky = [], vsechnyNab = [], pozadavky = [], akt = null, nast = null, rezim = 'seznam';
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { if (el) { el.className = 'msg ' + typ; el.textContent = t; } };

export async function initObjednavky(el, zakaznici) {
  root = el; zak = zakaznici;
  root.innerHTML = `
    <div class="row" style="margin-bottom:14px;justify-content:space-between">
      <div class="row" role="group" aria-label="Zobrazit">
        <button class="btn small" type="button" data-r="seznam" aria-pressed="true">Objednávky</button>
        <button class="btn ghost small" type="button" data-r="eshop" aria-pressed="false">Z e-shopu <span class="badge wait" id="oCntEs" hidden></span></button>
        <button class="btn ghost small" type="button" data-r="nedodane" aria-pressed="false">Nedodané položky <span class="badge wait" id="oCntNed" hidden></span></button>
      </div>
      <span class="muted" id="oInfo"></span>
    </div>
    <div id="oSeznam">
      <div class="row" style="margin-bottom:14px">
        <div><label for="oF" class="sr">Stav</label><select id="oF"><option value="otevrene">Otevřené (nové, potvrzené, částečně dodané)</option><option value="">Všechny</option>
          ${Object.keys(STAVY_O).map(k => `<option value="${k}">${{ nova: 'Nové', potvrzena: 'Potvrzené', castecne: 'Částečně dodané', vyrizena: 'Vyřízené', storno: 'Storno' }[k]}</option>`).join('')}</select></div>
        <div style="flex:1;min-width:200px"><label for="oQ" class="sr">Hledat</label><input id="oQ" type="search" placeholder="Hledat číslo, zákazníka, IČO nebo díl"></div>
        <button class="btn" id="oNova" type="button">Nová objednávka</button>
      </div>
      <div class="msg" id="oMsgTop" style="margin-bottom:14px"></div>
      <div class="card scroll"><table><thead><tr><th>Číslo</th><th>Zákazník</th><th>Přijata</th><th>Termín</th><th class="r">Bez DPH</th><th>Dodáno</th><th>Stav</th></tr></thead><tbody id="oTab"></tbody></table>
      <p class="muted" id="oPrazdne" hidden>Žádné objednávky v tomto výběru.</p></div>
    </div>
    <div id="oEs" hidden>
      <p class="muted" style="margin:0 0 12px">Objednávky, které zákazníci odeslali sami v e-shopu z vaší nabídky nebo ze svého nákupního seznamu. Kliknutím na „Založit objednávku“ se předvyplní objednávka s cenami zákazníka, po uložení dostane číslo a zákazník ji uvidí ve svém účtu.</p>
      <div class="card scroll"><table><thead><tr><th>Odesláno</th><th>Zákazník</th><th>Zdroj</th><th>Položky</th><th>Doprava, termín</th><th>Stav</th><th></th></tr></thead><tbody id="esTab"></tbody></table>
      <p class="muted" id="esPrazdne" hidden>Zatím žádné objednávky z e-shopu.</p></div>
    </div>
    <div id="oNed" hidden>
      <p class="muted" style="margin:0 0 12px">Položky objednávek, které zákazník ještě nedostal. Zelené řádky už jde ze skladu dodat celé.</p>
      <div class="card scroll"><table><thead><tr><th>Objednávka</th><th>Zákazník</th><th>Díl</th><th class="r">Chybí dodat</th><th class="r">Skladem</th><th>Termín</th></tr></thead><tbody id="nTab"></tbody></table>
      <p class="muted" id="nPrazdne" hidden>Všechny objednávky jsou dodané.</p></div>
    </div>
    <div class="card stack" id="oDet" style="margin-top:20px" hidden></div>`;
  root.querySelectorAll('[data-r]').forEach(b => b.onclick = () => prepni(b.dataset.r));
  $('#oF').onchange = tabulka; $('#oQ').oninput = tabulka;
  $('#oNova').onclick = () => editor(nova());
  $('#oTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) editor(obj.find(o => o.id === tr.dataset.id)); });
  $('#oTab').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') editor(obj.find(o => o.id === tr.dataset.id)); });
  $('#nTab').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) editor(obj.find(o => o.id === tr.dataset.id)); });
  $('#esTab').addEventListener('click', e => {
    const b = e.target.closest('[data-zal]'); if (b) return zalozitZPozadavku(pozadavky.find(r => r.id === b.dataset.zal));
    const z = e.target.closest('[data-zam]'); if (z) return zamitnout(pozadavky.find(r => r.id === z.dataset.zam), z);
    const o = e.target.closest('[data-oo]'); if (o) { e.preventDefault(); const x = obj.find(q => q.id === o.dataset.oo); if (x) { prepni('seznam'); editor(x); } }
  });
  await nacti();
  if (pozadavky.some(r => r.status === 'nova')) prepni('eshop');
}

async function nacti() {
  try {
    const [k, o, a, c, n, s, pz, rq] = await Promise.all([nactiKatalog(), getDocs(collection(db, 'orders')), getDocs(collection(db, 'productAdmin')),
      getDocs(collection(db, 'customerAdmin')), getDocs(collection(db, 'offers')), nastaveniFakturace(), getDocs(collection(db, 'orderNotes')),
      getDocs(collection(db, 'orderRequests')).catch(() => ({ docs: [] }))]);
    pozadavky = rq.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => (y.createdAt?.toMillis?.() || 0) - (x.createdAt?.toMillis?.() || 0));
    const pozn = Object.fromEntries(pz.docs.map(d => [d.id, d.data().text || '']));
    produkty = k.produkty; ceniky = k.ceniky; nast = s;
    adm = Object.fromEntries(a.docs.map(d => [d.id, d.data()]));
    karty = Object.fromEntries(c.docs.map(d => [d.id, d.data()]));
    obj = o.docs.map(d => ({ id: d.id, ...d.data(), poznamkaInterni: pozn[d.id] || '' })).sort((x, y) => String(y.cislo).localeCompare(String(x.cislo), 'cs', { numeric: true }));
    vsechnyNab = n.docs.map(d => ({ id: d.id, ...d.data() }));
    nabidky = vsechnyNab.filter(x => x.status === 'prijata');
  } catch (err) { zprava($('#oMsgTop'), chyba(err), 'err'); return; }
  tabulka(); nedodane(); eshop();
}

// ---------- objednávky z e-shopu ----------
const ST_RQ = { nova: '<span class="badge wait">nová</span>', prevzata: '<span class="badge ok">převzata</span>', zamitnuta: '<span class="badge no">zamítnuta</span>', zrusena: '<span class="badge no">zrušena zákazníkem</span>' };
function eshop() {
  const nove = pozadavky.filter(r => r.status === 'nova').length;
  $('#oCntEs').hidden = !nove; $('#oCntEs').textContent = nove;
  $('#esPrazdne').hidden = pozadavky.length > 0;
  $('#esTab').innerHTML = pozadavky.map(r => {
    const z = zak.find(x => x.uid === r.uid), firma = z?.firma || r.zakaznik?.firma || r.zakaznik?.email || '';
    return `<tr style="cursor:default${r.status === 'nova' ? ';background:var(--orsoft)' : ''}"><td>${esc(r.createdAt?.toDate?.().toLocaleString('cs-CZ', { dateStyle: 'short', timeStyle: 'short' }) || '')}</td>
      <td><b>${esc(firma)}</b>${r.zakaznik?.jmeno ? `<br><small class="muted">${esc(r.zakaznik.jmeno)}${r.zakaznik.telefon ? ', ' + esc(r.zakaznik.telefon) : ''}</small>` : ''}</td>
      <td>${r.zdroj === 'nabidka' ? 'nabídka <b>' + esc(r.offerCislo) + '</b>' : 'seznam „' + esc(r.seznamNazev) + '“' + (r.stroj ? `<br><small class="muted">${esc(r.stroj)}</small>` : '')}${r.cisloObjZakaznika ? `<br><small class="muted">č. zákazníka ${esc(r.cisloObjZakaznika)}</small>` : ''}</td>
      <td>${(r.polozky || []).map(p => `<div class="nhrow" style="margin-bottom:4px">${nahled(p.productId)}<small>${esc(p.kod || p.nazev)} ${esc(p.mnozstvi)}×</small></div>`).join('')}${r.poznamka ? `<br><small class="muted">„${esc(r.poznamka)}“</small>` : ''}</td>
      <td>${r.doprava === 'prepravce' ? 'přepravcem' : 'osobní odběr'}${r.termin ? '<br>' + esc(czDatum(r.termin)) : ''}</td>
      <td>${ST_RQ[r.status] || esc(r.status)}${r.orderCislo ? `<br><a href="#" data-oo="${esc(r.orderId)}">${esc(r.orderCislo)}</a>` : ''}${r.duvod ? `<br><small class="muted">${esc(r.duvod)}</small>` : ''}</td>
      <td style="white-space:nowrap">${r.status === 'nova' ? `<button class="btn small" type="button" data-zal="${esc(r.id)}">Založit objednávku</button> <button class="btn ghost small" type="button" data-zam="${esc(r.id)}">Zamítnout</button>` : ''}</td></tr>`;
  }).join('');
}

async function zalozitZPozadavku(r) {
  if (!r) return;
  const z = zak.find(x => x.uid === r.uid);
  const extra = { requestId: r.id, doprava: r.doprava || 'osobni', termin: r.termin || null,
    poznamka: r.cisloObjZakaznika ? 'Vaše číslo objednávky: ' + r.cisloObjZakaznika : '',
    poznamkaInterni: r.poznamka ? 'Poznámka zákazníka z e-shopu: ' + r.poznamka : '' };
  if (r.zdroj === 'nabidka') {
    const offer = vsechnyNab.find(n => n.id === r.offerId) || { id: r.offerId, cislo: r.offerCislo, customerUid: r.uid, zakaznik: r.zakaznik, polozky: r.polozky };
    return zNabidky(offer, extra);
  }
  const pol = await Promise.all((r.polozky || []).map(async x => {
    const p = produkty.find(q => q.id === x.productId), c = await cenaPro(r.uid, z?.approval?.priceGroup, x.productId);
    return polozkaZ(p, { ...x, cenaKatalog: c.cena, cena: c.cena, sleva: 0 });
  }));
  otevritNovou({ uid: r.uid, zakaznik: zakaznikZ(z, r.zakaznik), cisloOdberatele: karty[r.uid]?.cisloOdberatele || '', objednal: r.zakaznik?.jmeno || z?.jmeno || '', zdroj: 'eshop', polozky: pol, ...extra });
}
async function zamitnout(r, btn) {
  const duvod = prompt(`Zamítnout objednávku zákazníka ${r.zakaznik?.firma || ''}? Důvod uvidí zákazník ve svém účtu:`, '');
  if (duvod === null) return;
  btn.disabled = true;
  try { await setDoc(doc(db, 'orderRequests', r.id), { status: 'zamitnuta', duvod: duvod.trim(), updatedAt: serverTimestamp() }, { merge: true }); Object.assign(r, { status: 'zamitnuta', duvod: duvod.trim() }); eshop(); }
  catch (err) { zprava($('#oMsgTop'), chyba(err), 'err'); btn.disabled = false; }
}
export async function obnov() { if (root) await nacti(); }

function prepni(r) {
  rezim = r;
  root.querySelectorAll('[data-r]').forEach(b => { const on = b.dataset.r === r; b.setAttribute('aria-pressed', on); b.className = 'btn small' + (on ? '' : ' ghost'); });
  $('#oSeznam').hidden = r !== 'seznam'; $('#oNed').hidden = r !== 'nedodane'; $('#oEs').hidden = r !== 'eshop';
}

const nova = () => ({ status: 'nova', polozky: [], datum: dnes(), zdroj: 'telefon', doprava: 'osobni', zakaznik: {} });
const dodanoTxt = o => { const c = (o.polozky || []).reduce((s, p) => s + (Number(p.mnozstvi) || 0), 0), d = (o.polozky || []).reduce((s, p) => s + (Number(p.dodano) || 0), 0); return c ? `${mn(d)} / ${mn(c)}` : ''; };

function tabulka() {
  const f = $('#oF').value, q = norm($('#oQ').value);
  const rows = obj.filter(o => (!f || (f === 'otevrene' ? OTEVRENE.includes(o.status) : o.status === f)) &&
    (!q || norm([o.cislo, o.zakaznik?.firma, o.zakaznik?.ico, o.objednal, ...(o.polozky || []).map(p => p.kod + ' ' + p.nazev)].join(' ')).includes(q)));
  $('#oPrazdne').hidden = rows.length > 0;
  const otev = obj.filter(o => OTEVRENE.includes(o.status)), po = otev.filter(o => o.termin && o.termin < dnes()).length;
  $('#oInfo').textContent = otev.length ? `Otevřených: ${otev.length}${po ? `, po termínu ${po}` : ''}` : '';
  $('#oTab').innerHTML = rows.map(o => `<tr data-id="${esc(o.id)}" tabindex="0" aria-selected="${o.id === akt?.id}"><td><b>${esc(o.cislo)}</b>${o.offerCislo ? `<br><small class="muted">z nabídky ${esc(o.offerCislo)}</small>` : ''}</td>
    <td>${esc(o.zakaznik?.firma || '')}${o.objednal ? `<br><small class="muted">${esc(o.objednal)}</small>` : ''}</td><td>${esc(czDatum(o.datum))}</td>
    <td>${esc(czDatum(o.termin))}${OTEVRENE.includes(o.status) && o.termin && o.termin < dnes() ? ' <span class="badge wait">po termínu</span>' : ''}</td>
    <td class="r" style="white-space:nowrap">${kc(o.totalBezDph ?? soucet(o.polozky || []))}</td><td>${esc(dodanoTxt(o))}</td><td>${STAVY_O[o.status] || ''}</td></tr>`).join('');
}

function nedodane() {
  const rows = [];
  for (const o of obj.filter(x => OTEVRENE.includes(x.status))) for (const p of o.polozky || []) { const z = zbyva(p); if (z > 0) rows.push({ o, p, z }); }
  rows.sort((a, b) => String(a.o.termin || a.o.datum).localeCompare(String(b.o.termin || b.o.datum)));
  $('#nPrazdne').hidden = rows.length > 0;
  $('#oCntNed').hidden = !rows.length; $('#oCntNed').textContent = rows.length;
  $('#nTab').innerHTML = rows.map(({ o, p, z }) => {
    const sk = p.productId ? Number(adm[p.productId]?.skladem) || 0 : null, lze = sk != null && sk >= z;
    return `<tr data-id="${esc(o.id)}" tabindex="0" style="${lze ? 'background:color-mix(in srgb,var(--ok) 8%,transparent)' : ''}"><td><b>${esc(o.cislo)}</b></td><td>${esc(o.zakaznik?.firma || '')}</td>
      <td><b>${esc(p.kod || '')}</b> ${esc(p.nazev)}</td><td class="r">${mn(z)} ${esc(p.jednotka || 'ks')}</td><td class="r">${sk == null ? '–' : mn(sk)}${lze ? ' <span class="badge ok">lze dodat</span>' : ''}</td>
      <td>${esc(czDatum(o.termin))}${o.termin && o.termin < dnes() ? ' <span class="badge wait">po termínu</span>' : ''}</td></tr>`;
  }).join('');
}

// ---------- ceny zákazníka ----------
async function cenaPro(uid, priceGroup, productId) {
  if (uid) { try { const f = (await getDoc(doc(db, 'customerPrices', uid, 'items', productId))).data(); if (platnaFix(f)) return { cena: f.price, zdroj: 'fixní cena' }; } catch {} }
  if (priceGroup && ceniky[priceGroup]?.[productId] != null) return { cena: ceniky[priceGroup][productId], zdroj: 'kategorie ' + nazevKat(priceGroup) };
  const a = adm[productId]?.ceny || {};
  if (a.public != null) return { cena: a.public, zdroj: 'koncová cena' };
  return { cena: 0, zdroj: 'bez ceny' };
}

// ---------- editor ----------
export function novaPro(uid) { otevritNovou({}); $('#eZak').value = uid; $('#eZak').dispatchEvent(new Event('change')); }
export function otevritNovou(predvyplneni) { prepni('seznam'); editor({ ...nova(), ...predvyplneni }); }

export async function zNabidky(offer, extra = {}) {
  const z = zak.find(x => x.uid === offer.customerUid);
  otevritNovou({
    ...extra,
    uid: offer.customerUid || null, zakaznik: zakaznikZ(z, offer.zakaznik), cisloOdberatele: karty[offer.customerUid]?.cisloOdberatele || '',
    objednal: offer.zakaznik?.jmeno || z?.jmeno || '', zdroj: 'nabidka', offerId: offer.id, offerCislo: offer.cislo,
    polozky: (offer.polozky || []).map(p => polozkaZ(produkty.find(x => x.id === p.productId), { ...p, cenaKatalog: p.cena, sleva: 0 }))
  });
}

const zakaznikZ = (z, zal = {}) => ({
  firma: z?.firma || zal.firma || '', ico: z?.ico || zal.ico || '', dic: z?.dic || zal.dic || '', ulice: z?.ulice || zal.ulice || '', mesto: z?.mesto || zal.mesto || '',
  psc: z?.psc || zal.psc || '', jmeno: z?.jmeno || zal.jmeno || '', email: z?.email || zal.email || '', telefon: z?.telefon || zal.telefon || '',
  priceGroup: z?.approval?.priceGroup || zal.priceGroup || null
});
const polozkaZ = (p, x = {}) => ({
  productId: p?.id || x.productId || null, kod: p?.kod || x.kod || '', skladoveCislo: p?.skladoveCislo || x.skladoveCislo || '', nazev: p?.nazev || x.nazev || '',
  jednotka: p?.jednotka || x.jednotka || 'ks', mnozstvi: Number(x.mnozstvi) || Math.max(1, Number(p?.minOdber) || 1), cenaKatalog: Number(x.cenaKatalog ?? x.cena) || 0,
  sleva: Number(x.sleva) || 0, cena: Number(x.cena) || 0, sazba: Number(x.sazba ?? nast?.sazba ?? 21), dodano: Number(x.dodano) || 0
});

function editor(o) {
  akt = { ...o, zakaznik: { ...(o.zakaznik || {}) }, polozky: (o.polozky || []).map(p => ({ ...p })) };
  tabulka();
  const det = $('#oDet'); det.hidden = false;
  const zamceno = ['vyrizena', 'storno'].includes(o.status);
  const zk = akt.zakaznik;
  const opt = (m, v) => Object.entries(m).map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const nabZak = nabidky.filter(n => !obj.some(x => x.offerId === n.id && x.status !== 'storno'));
  det.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>${o.id ? 'Objednávka ' + esc(o.cislo) : 'Nová objednávka'} ${STAVY_O[o.status] || ''}</h2>
      <button class="btn ghost small" type="button" id="eZav">Zavřít</button></div>
    ${!o.id && nabZak.length ? `<div class="row"><div style="flex:1;min-width:240px"><label for="eNab">Převzít z přijaté nabídky</label><select id="eNab"><option value="">– nepřebírat –</option>${nabZak.map(n => `<option value="${esc(n.id)}">${esc(n.cislo)} · ${esc(n.zakaznik?.firma || '')} · ${kc(n.celkem ?? 0)}</option>`).join('')}</select></div></div>` : ''}
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div style="grid-column:span 2"><label for="eZak">Registrovaný zákazník</label><select id="eZak"><option value="">– jiný odběratel (vyplnit ručně) –</option>${zak.map(z => `<option value="${esc(z.uid)}"${z.uid === o.uid ? ' selected' : ''}>${esc(z.firma || z.email)}${z.approval?.priceGroup ? ' (' + esc(nazevKat(z.approval.priceGroup)) + ')' : ''}</option>`).join('')}</select></div>
      <div><label for="eObj">Objednal</label><input id="eObj" value="${esc(o.objednal || zk.jmeno || '')}" placeholder="jméno"></div>
      <div><label for="eCod">Číslo odběratele</label><input id="eCod" value="${esc(o.cisloOdberatele || '')}" placeholder="např. 1041"></div>
      <div style="grid-column:span 2"><label for="z_firma">Odběratel (firma)</label><input id="z_firma" value="${esc(zk.firma || '')}"></div>
      <div><label for="z_ico">IČO</label><div class="row" style="flex-wrap:nowrap;gap:6px"><input id="z_ico" value="${esc(zk.ico || '')}" inputmode="numeric" maxlength="8"><button class="btn ghost small" type="button" id="eAres" title="Doplnit název a adresu z ARES">ARES</button></div></div>
      <div><label for="z_dic">DIČ</label><input id="z_dic" value="${esc(zk.dic || '')}"></div>
      <div style="grid-column:span 2"><label for="z_ulice">Ulice a číslo</label><input id="z_ulice" value="${esc(zk.ulice || '')}"></div>
      <div><label for="z_psc">PSČ</label><input id="z_psc" value="${esc(zk.psc || '')}"></div>
      <div><label for="z_mesto">Obec</label><input id="z_mesto" value="${esc(zk.mesto || '')}"></div>
      <div style="grid-column:span 2"><label for="z_email">E-mail</label><input id="z_email" type="email" value="${esc(zk.email || '')}"></div>
      <div style="grid-column:span 2"><label for="z_telefon">Telefon</label><input id="z_telefon" value="${esc(zk.telefon || '')}"></div>
      <div><label for="eDat">Přijata</label><input id="eDat" type="date" value="${esc(o.datum || dnes())}"></div>
      <div><label for="eTer">Požadovaný termín</label><input id="eTer" type="date" value="${esc(o.termin || '')}"></div>
      <div><label for="eZdr">Jak objednal</label><select id="eZdr">${opt(ZDROJE, o.zdroj)}</select></div>
      <div><label for="eDop">Doprava</label><select id="eDop">${opt(DOPRAVA, o.doprava)}</select></div>
    </div>
    <div class="scroll"><table><thead><tr><th>Díl</th><th class="r">Množství</th><th class="r">Ceníková cena</th><th class="r">Sleva %</th><th class="r">Cena/j. bez DPH</th><th class="r">Celkem</th><th class="r">Dodáno</th><th></th></tr></thead><tbody id="ePol"></tbody>
    <tfoot><tr><td colspan="5" class="r"><b>Celkem bez DPH</b></td><td class="r" id="eSum"></td><td colspan="2"></td></tr></tfoot></table></div>
    ${zamceno ? '' : `<div class="row">
      <div style="flex:1;min-width:240px"><label for="eAdd" class="sr">Přidat díl</label><input id="eAdd" list="eList" placeholder="Přidat díl: začněte psát kód, číslo FIMAS nebo název…"><datalist id="eList">${produkty.map(p => `<option value="${esc(p.kod)} – ${esc(p.nazev)}${p.skladoveCislo ? ' · ' + esc(p.skladoveCislo) : ''}">`).join('')}</datalist></div>
      <button class="btn ghost" type="button" id="eAddBtn">Přidat</button>
      <button class="btn ghost" type="button" id="eVolna">Položka mimo katalog</button>
      <button class="btn ghost" type="button" id="eSlAll" title="Nastaví stejnou slevu všem položkám">Sleva na vše</button>
    </div>`}
    <div class="grid2">
      <div><label for="ePoz">Poznámka (tiskne se na fakturu)</label><textarea id="ePoz">${esc(o.poznamka || '')}</textarea></div>
      <div><label for="ePoi">Interní poznámka <small>(zákazník ji nevidí)</small></label><textarea id="ePoi">${esc(o.poznamkaInterni || '')}</textarea></div>
    </div>
    <div class="msg" role="status" id="eMsg"></div>
    <div class="row">
      ${zamceno ? '' : `<button class="btn${o.id ? ' ghost' : ''}" type="button" id="eUloz">${o.id ? 'Uložit změny' : 'Uložit objednávku'}</button>`}
      ${o.id && o.status === 'nova' ? '<button class="btn ghost" type="button" id="ePotv">Potvrdit zákazníkovi</button>' : ''}
      ${o.id && OTEVRENE.includes(o.status) ? '<button class="btn" type="button" id="eFak">Vyfakturovat dodávku</button>' : ''}
      ${o.id ? '<button class="btn ghost" type="button" id="eTisk">Potvrzení objednávky / PDF</button><button class="btn ghost" type="button" id="eMail">E-mail zákazníkovi</button>' : ''}
      ${o.id && OTEVRENE.includes(o.status) && !(o.faktury || []).length ? '<button class="btn ghost" type="button" id="eSto">Stornovat</button>' : ''}
      ${o.id && o.status === 'castecne' ? '<button class="btn ghost" type="button" id="eUzav" title="Zbytek se už dodávat nebude">Uzavřít bez dodání zbytku</button>' : ''}
    </div>
    ${(o.faktury || []).length ? `<p style="margin:0"><b>Faktury:</b> ${o.faktury.map(f => `<a href="#" data-fa="${esc(f.id)}">${esc(f.cislo)}</a> (dávka ${esc(f.davka)})`).join(', ')}</p>` : ''}
    <p class="muted" style="margin:0">Ceny se doplní podle zákazníka: fixní cena má přednost před cenovou kategorií. „Vyfakturovat dodávku“ vystaví fakturu na to, co se teď vydává, a odepíše to ze skladu. Co zbyde, zůstane v nedodaných a fakturuje se další dávkou.</p>
    <div id="eFakForm"></div>`;
  if (zamceno) det.querySelectorAll('.grid2 input,.grid2 select,.grid2 textarea').forEach(x => x.disabled = true);
  polozky();
  const on = (id, f) => { const b = $(id); if (b) b.onclick = f; };
  on('#eZav', () => { det.hidden = true; akt = null; tabulka(); });
  $('#eNab')?.addEventListener('change', e => { const n = nabidky.find(x => x.id === e.target.value); if (n) zNabidky(n); });
  $('#eZak').onchange = async () => {
    const z = zak.find(x => x.uid === $('#eZak').value);
    akt.uid = z?.uid || null;
    if (z) {
      akt.zakaznik = zakaznikZ(z);
      for (const k of ['firma', 'ico', 'dic', 'ulice', 'psc', 'mesto', 'email', 'telefon']) $('#z_' + k).value = akt.zakaznik[k] || '';
      if (!$('#eObj').value) $('#eObj').value = z.jmeno || '';
      if (karty[z.uid]?.cisloOdberatele && !$('#eCod').value) $('#eCod').value = karty[z.uid].cisloOdberatele;
      // přecenit položky podle nového zákazníka
      for (const p of akt.polozky) if (p.productId && !p.dodano) { const c = await cenaPro(z.uid, akt.zakaznik.priceGroup, p.productId); p.cenaKatalog = c.cena; p.cena = r2(c.cena * (1 - (p.sleva || 0) / 100)); p.zdroj = c.zdroj; }
      polozky();
    } else akt.zakaznik.priceGroup = null;
  };
  on('#eAres', ares);
  const pridat = async () => {
    const v = $('#eAdd').value.trim(), kod = v.split(' – ')[0];
    const p = produkty.find(x => x.kod === kod) || produkty.find(x => norm(x.kod) === norm(v) || (x.skladoveCislo && String(x.skladoveCislo) === v));
    if (!p) return zprava($('#eMsg'), 'Díl nenalezen. Vyberte ho ze seznamu, nebo použijte „Položka mimo katalog“.', 'err');
    zprava($('#eMsg'), '');
    const x = akt.polozky.find(q => q.productId === p.id);
    if (x) x.mnozstvi = (Number(x.mnozstvi) || 0) + 1;
    else { const c = await cenaPro(akt.uid, akt.zakaznik.priceGroup, p.id); akt.polozky.push({ ...polozkaZ(p, { cenaKatalog: c.cena, cena: c.cena }), zdroj: c.zdroj }); }
    $('#eAdd').value = ''; polozky(); $('#eAdd').focus();
  };
  on('#eAddBtn', pridat);
  $('#eAdd')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pridat(); } });
  on('#eVolna', () => { akt.polozky.push(polozkaZ(null, { nazev: '', mnozstvi: 1, cena: 0 })); polozky(); det.querySelector('#ePol tr:last-child input')?.focus(); });
  on('#eSlAll', () => {
    const s = cislo(prompt('Sleva v % pro všechny položky (0 = bez slevy):', '0'));
    if (s == null) return;
    for (const p of akt.polozky) if (!p.dodano) { p.sleva = s; p.cena = r2((p.cenaKatalog || 0) * (1 - s / 100)); }
    polozky();
  });
  on('#eUloz', e => ulozit(e.target));
  on('#ePotv', e => zmenaStavu(e.target, 'potvrzena'));
  on('#eSto', e => { if (confirm(`Stornovat objednávku ${akt.cislo}?`)) zmenaStavu(e.target, 'storno'); });
  on('#eUzav', e => { if (confirm('Uzavřít objednávku? Nedodané položky zmizí z nedodaných a už se nebudou fakturovat.')) zmenaStavu(e.target, 'vyrizena'); });
  on('#eFak', fakturaForm);
  on('#eTisk', () => tiskPotvrzeni(akt));
  on('#eMail', () => mail(akt));
  det.querySelectorAll('[data-fa]').forEach(a => a.onclick = e => { e.preventDefault(); document.dispatchEvent(new CustomEvent('otevrit-fakturu', { detail: a.dataset.fa })); });
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function ares() {
  const ico = $('#z_ico').value.replace(/\D/g, '');
  if (ico.length !== 8) return zprava($('#eMsg'), 'IČO musí mít 8 číslic.', 'err');
  try {
    const r = await fetch('https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/' + ico);
    if (!r.ok) throw new Error('ARES nenašel IČO ' + ico);
    const a = await r.json(), s = a.sidlo || {};
    $('#z_firma').value = a.obchodniJmeno || $('#z_firma').value;
    $('#z_dic').value = a.dic || $('#z_dic').value;
    const ul = [s.nazevUlice || s.nazevCastiObce, [s.cisloDomovni, s.cisloOrientacni].filter(Boolean).join('/')].filter(Boolean).join(' ');
    if (ul) $('#z_ulice').value = ul;
    if (s.psc) $('#z_psc').value = String(s.psc).replace(/^(\d{3})(\d{2})$/, '$1 $2');
    if (s.nazevObce) $('#z_mesto').value = s.nazevObce;
    zprava($('#eMsg'), 'Doplněno z ARES.', 'ok');
  } catch (err) { zprava($('#eMsg'), 'ARES se nepodařilo načíst: ' + (err.message || err) + '. Vyplňte údaje ručně.', 'err'); }
}

function polozky() {
  const tb = $('#ePol'), zamceno = ['vyrizena', 'storno'].includes(akt.status);
  tb.innerHTML = akt.polozky.length ? akt.polozky.map((p, i) => {
    const dis = zamceno ? 'disabled' : '', disMn = zamceno ? 'disabled' : `min="${p.dodano || 0}"`;
    const sk = p.productId ? adm[p.productId]?.skladem : null;
    const info = p.productId ? `<br><small class="muted">${p.skladoveCislo ? 'FIMAS ' + esc(p.skladoveCislo) + ' · ' : ''}skladem ${sk != null ? mn(sk) : '–'}${p.zdroj ? ' · ' + esc(p.zdroj) : ''}</small>` : '';
    const dil = p.productId ? `<b>${esc(p.kod)}</b> ${esc(p.nazev)}${info}`
      : `<input data-i="${i}" data-k="nazev" value="${esc(p.nazev)}" placeholder="Název položky" style="min-height:38px" aria-label="Název položky" ${dis}>`;
    const inp = (k, w, step, extra = dis) => `<input data-i="${i}" data-k="${k}" type="number" step="${step}" value="${esc(p[k] ?? '')}" style="width:${w}px;min-height:38px" ${extra}>`;
    return `<tr style="cursor:default"><td>${p.productId ? sNahledem(p.productId, dil) : dil}</td><td class="r">${inp('mnozstvi', 80, 1, disMn)}</td><td class="r">${inp('cenaKatalog', 110, 0.01)}</td>
      <td class="r">${inp('sleva', 70, 0.1)}</td><td class="r">${inp('cena', 110, 0.01)}</td><td class="r" style="white-space:nowrap">${kc((Number(p.mnozstvi) || 0) * (Number(p.cena) || 0))}</td>
      <td class="r">${mn(p.dodano || 0)}</td><td>${zamceno || p.dodano ? '' : `<button class="btn ghost small" type="button" data-del="${i}" aria-label="Odebrat položku">✕</button>`}</td></tr>`;
  }).join('') : '<tr style="cursor:default"><td colspan="8" class="muted">Zatím žádné položky. Přidejte díl níže.</td></tr>';
  $('#eSum').textContent = kc(soucet(akt.polozky));
  tb.querySelectorAll('input').forEach(inp => inp.onchange = () => {
    const p = akt.polozky[inp.dataset.i], k = inp.dataset.k;
    if (k === 'nazev') p.nazev = inp.value.trim();
    else {
      p[k] = cislo(inp.value) ?? 0;
      if (k === 'mnozstvi' && p.mnozstvi < (p.dodano || 0)) p.mnozstvi = p.dodano;
      if (k === 'cenaKatalog' || k === 'sleva') p.cena = r2((p.cenaKatalog || 0) * (1 - (p.sleva || 0) / 100));
      if (k === 'cena') p.sleva = p.cenaKatalog ? r2((1 - p.cena / p.cenaKatalog) * 100) : 0;
      if (k === 'cena' && !p.cenaKatalog) p.cenaKatalog = p.cena;
    }
    polozky();
  });
  tb.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { akt.polozky.splice(b.dataset.del, 1); polozky(); });
}

function sberHlavicky() {
  akt.zakaznik = { ...akt.zakaznik, ...Object.fromEntries(['firma', 'ico', 'dic', 'ulice', 'psc', 'mesto', 'email', 'telefon'].map(k => [k, $('#z_' + k).value.trim()])) };
  akt.objednal = $('#eObj').value.trim(); akt.cisloOdberatele = $('#eCod').value.trim();
  akt.datum = $('#eDat').value || dnes(); akt.termin = $('#eTer').value || null;
  akt.zdroj = $('#eZdr').value; akt.doprava = $('#eDop').value;
  akt.poznamka = $('#ePoz').value.trim(); akt.poznamkaInterni = $('#ePoi').value.trim();
}

const cistePolozky = l => l.filter(p => (Number(p.mnozstvi) || 0) > 0 && (p.productId || p.nazev)).map(p => ({
  productId: p.productId || null, kod: p.kod || '', skladoveCislo: p.skladoveCislo || '', nazev: p.nazev || '', jednotka: p.jednotka || 'ks',
  mnozstvi: Number(p.mnozstvi) || 0, cenaKatalog: r2(p.cenaKatalog), sleva: r2(p.sleva), cena: r2(p.cena), sazba: Number(p.sazba ?? 21), dodano: Number(p.dodano) || 0
}));

async function ulozit(btn) {
  const m = $('#eMsg');
  if (!akt.status || ['vyrizena', 'storno'].includes(akt.status)) return;
  sberHlavicky();
  if (!akt.zakaznik.firma) { $('#z_firma').focus(); return zprava(m, 'Vyplňte odběratele (firmu nebo jméno).', 'err'); }
  const pol = cistePolozky(akt.polozky);
  if (!pol.length) return zprava(m, 'Přidejte aspoň jednu položku s množstvím.', 'err');
  if (pol.some(p => !p.cena)) if (!confirm('Některé položky mají nulovou cenu. Uložit přesto?')) return;
  const data = {
    uid: akt.uid || null, zakaznik: akt.zakaznik, cisloOdberatele: akt.cisloOdberatele, objednal: akt.objednal, datum: akt.datum, termin: akt.termin,
    zdroj: akt.zdroj, doprava: akt.doprava, poznamka: akt.poznamka, offerId: akt.offerId || null, offerCislo: akt.offerCislo || null,
    polozky: pol, totalBezDph: soucet(pol), status: stavZDodani(pol, akt.status), updatedAt: serverTimestamp()
  };
  btn.disabled = true;
  try {
    const ref = akt.id ? doc(db, 'orders', akt.id) : doc(collection(db, 'orders'));
    await runTransaction(db, async tx => {
      if (!akt.id) { data.cislo = await dalsiCisloTx(tx, 'O' + new Date().getFullYear() + '-'); data.createdAt = serverTimestamp(); data.faktury = []; }
      tx.set(ref, data, { merge: true });
      tx.set(doc(db, 'orderNotes', ref.id), { text: akt.poznamkaInterni || '' });
      if (!akt.id && akt.requestId) tx.set(doc(db, 'orderRequests', akt.requestId), { status: 'prevzata', orderId: ref.id, orderCislo: data.cislo, updatedAt: serverTimestamp() }, { merge: true });
      if (akt.uid && akt.cisloOdberatele && karty[akt.uid]?.cisloOdberatele !== akt.cisloOdberatele) tx.set(doc(db, 'customerAdmin', akt.uid), { cisloOdberatele: akt.cisloOdberatele }, { merge: true });
    });
    if (akt.uid && akt.cisloOdberatele) karty[akt.uid] = { ...karty[akt.uid], cisloOdberatele: akt.cisloOdberatele };
    const nov = { ...akt, ...data, id: ref.id, cislo: data.cislo || akt.cislo, faktury: akt.faktury || [], createdAt: akt.createdAt || { toDate: () => new Date(), toMillis: () => Date.now() } };
    const i = obj.findIndex(x => x.id === ref.id); if (i >= 0) obj[i] = nov; else obj.unshift(nov);
    if (akt.requestId && !akt.id) { const r = pozadavky.find(x => x.id === akt.requestId); if (r) Object.assign(r, { status: 'prevzata', orderId: ref.id, orderCislo: nov.cislo }); eshop(); }
    delete nov.requestId;
    nedodane(); editor(nov);
    zprava($('#eMsg'), 'Objednávka uložena.', 'ok');
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}

function stavZDodani(pol, puvodni) {
  const dod = pol.reduce((s, p) => s + (Number(p.dodano) || 0), 0);
  if (!dod) return puvodni === 'potvrzena' ? 'potvrzena' : 'nova';
  return pol.every(p => zbyva(p) === 0) ? 'vyrizena' : 'castecne';
}

async function zmenaStavu(btn, status) {
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'orders', akt.id), { status, updatedAt: serverTimestamp(), ...(status === 'potvrzena' ? { confirmedAt: serverTimestamp() } : {}) }, { merge: true });
    const nov = { ...akt, status }; obj[obj.findIndex(x => x.id === akt.id)] = nov; nedodane(); editor(nov);
    zprava($('#eMsg'), { storno: 'Objednávka stornována.', potvrzena: 'Potvrzeno. Pošlete zákazníkovi potvrzení e-mailem nebo jako PDF.', vyrizena: 'Objednávka uzavřena.' }[status] || 'Uloženo.', 'ok');
  } catch (err) { zprava($('#eMsg'), chyba(err), 'err'); btn.disabled = false; }
}

// ---------- vyfakturování dodávky ----------
function fakturaForm() {
  const el = $('#eFakForm');
  const zb = akt.polozky.map((p, i) => ({ p, i, z: zbyva(p) })).filter(x => x.z > 0);
  if (!zb.length) return zprava($('#eMsg'), 'Vše už je dodané a vyfakturované.', 'ok');
  const spl = karty[akt.uid]?.splatnostDni ?? nast.splatnost;
  el.innerHTML = `<div class="card stack" style="background:var(--orsoft);border-color:var(--orline);margin-top:10px">
    <h3>Vyfakturovat dodávku ${(akt.faktury || []).length + 1}. dávka</h3>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div><label for="fVys">Datum vystavení</label><input id="fVys" type="date" value="${dnes()}"></div>
      <div><label for="fDuz">Datum usk. zd. plnění</label><input id="fDuz" type="date" value="${dnes()}"></div>
      <div><label for="fSpl">Splatnost (dní)</label><input id="fSpl" type="number" min="0" step="1" value="${esc(spl)}"></div>
      <div><label for="fFor">Forma úhrady</label><select id="fFor">${FORMY_UHRADY.map(f => `<option${f === nast.formaUhrady ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></div>
    </div>
    <div class="scroll"><table><thead><tr><th>Díl</th><th class="r">Zbývá dodat</th><th class="r">Skladem</th><th class="r">Vydat a fakturovat nyní</th></tr></thead><tbody>
    ${zb.map(({ p, i, z }) => { const sk = p.productId ? Number(adm[p.productId]?.skladem) || 0 : null; const def = sk == null ? z : Math.max(0, Math.min(z, sk));
      return `<tr style="cursor:default"><td><b>${esc(p.kod || '')}</b> ${esc(p.nazev)}</td><td class="r">${mn(z)} ${esc(p.jednotka || 'ks')}</td><td class="r">${sk == null ? 'mimo sklad' : mn(sk)}</td>
      <td class="r"><input data-fi="${i}" type="number" min="0" max="${z}" step="1" value="${def}" style="width:90px;min-height:38px" aria-label="Vydat nyní"></td></tr>`; }).join('')}
    </tbody></table></div>
    <div class="msg" role="status" id="fMsg"></div>
    <div class="row"><button class="btn" type="button" id="fGo">Vystavit fakturu a odepsat ze skladu</button><button class="btn ghost" type="button" id="fZr">Zrušit</button></div>
    <p class="muted" style="margin:0">Předvyplněno je, kolik je skladem. Když vydáte víc, než sklad eviduje, zásoba půjde do mínusu (např. když díl ještě není naskladněný).</p></div>`;
  el.querySelector('#fZr').onclick = () => el.innerHTML = '';
  el.querySelector('#fGo').onclick = e => vyfakturovat(e.target, el);
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function vyfakturovat(btn, el) {
  const m = el.querySelector('#fMsg');
  const vydej = [...el.querySelectorAll('[data-fi]')].map(inp => ({ i: Number(inp.dataset.fi), q: Math.min(cislo(inp.value) || 0, zbyva(akt.polozky[inp.dataset.fi])) })).filter(x => x.q > 0);
  if (!vydej.length) return zprava(m, 'Zadejte aspoň u jedné položky množství k vydání.', 'err');
  const minus = vydej.filter(({ i, q }) => { const p = akt.polozky[i]; return p.productId && q > (Number(adm[p.productId]?.skladem) || 0); });
  if (minus.length && !confirm(`${minus.length} položek nemá dost kusů skladem a zásoba půjde do mínusu. Pokračovat?`)) return;
  const vys = el.querySelector('#fVys').value || dnes(), duzp = el.querySelector('#fDuz').value || vys, spl = cislo(el.querySelector('#fSpl').value) ?? nast.splatnost;
  const forma = el.querySelector('#fFor').value;
  const davka = (akt.faktury || []).length + 1;
  const fPol = vydej.map(({ i, q }) => { const p = akt.polozky[i]; return { productId: p.productId || null, cislo: p.skladoveCislo || p.kod || '', kod: p.kod || '', nazev: p.nazev, jednotka: p.jednotka || 'ks', mnozstvi: q, cenaKatalog: r2(p.cenaKatalog), sleva: r2(p.sleva), cena: r2(p.cena), sazba: Number(p.sazba ?? 21) }; });
  const v = spocitej(fPol, forma);
  btn.disabled = true;
  try {
    const fRef = doc(collection(db, 'invoices')), oRef = doc(db, 'orders', akt.id), sRef = doc(db, 'adminSettings', 'fakturace');
    const ids = [...new Set(fPol.filter(p => p.productId).map(p => p.productId))];
    let cisloF, vs, noveSkladem = {};
    const polNove = akt.polozky.map(p => ({ ...p }));
    for (const { i, q } of vydej) polNove[i].dodano = r2((Number(polNove[i].dodano) || 0) + q);
    const status = stavZDodani(polNove, akt.status);
    await runTransaction(db, async tx => {
      const s = { ...nast, ...((await tx.get(sRef)).data() || {}) };
      const stavy = await Promise.all(ids.map(id => tx.get(doc(db, 'productAdmin', id))));
      const n = Number(s.dalsi) || 1;
      cisloF = s.rada + String(n).padStart(Number(s.delkaCisla) || 5, '0'); vs = cisloF.replace(/\D/g, '').slice(-10);
      tx.set(sRef, { dalsi: n + 1 }, { merge: true });
      ids.forEach((id, k) => { const q = fPol.filter(p => p.productId === id).reduce((a, p) => a + p.mnozstvi, 0); noveSkladem[id] = r2((Number(stavy[k].data()?.skladem) || 0) - q); });
      tx.set(fRef, {
        cislo: cisloF, vs, datumVystaveni: vys, duzp, splatnost: zaDni(spl, vys), formaUhrady: forma,
        dodavatel: { ...FIRMA, ucet: s.ucet, banka: s.banka, swift: s.swift, iban: iban(s.ucet) },
        odberatel: { ...akt.zakaznik }, cisloOdberatele: akt.cisloOdberatele || '', objednal: akt.objednal || '', customerUid: akt.uid || null,
        orderId: akt.id, orderCislo: akt.cislo, davka, vystavil: s.vystavil, kontaktEmail: KONTAKT_EMAIL, text: s.text, poznamka: akt.poznamka || '',
        polozky: fPol, zaklad: v.zaklad, dph: v.dph, celkem: v.celkem, zaokrouhleni: v.zaokrouhleni, kUhrade: v.kUhrade, zaplaceno: 0,
        status: 'vystavena', createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      for (const p of fPol) if (p.productId) {
        tx.set(doc(collection(db, 'stockMoves')), { datum: duzp, typ: 'vydej', productId: p.productId, kod: p.kod, nazev: p.nazev, mnozstvi: -p.mnozstvi, cena: p.cena,
          doklad: cisloF, dokladTyp: 'faktura', refId: fRef.id, orderCislo: akt.cislo, odberatel: akt.zakaznik.firma || '', customerUid: akt.uid || null, ts: serverTimestamp() });
      }
      for (const id of ids) {
        tx.set(doc(db, 'productAdmin', id), { skladem: noveSkladem[id], updatedAt: serverTimestamp() }, { merge: true });
        tx.set(doc(db, 'products', id), { naSklade: noveSkladem[id] > 0 }, { merge: true });
      }
      tx.set(oRef, { polozky: cistePolozky(polNove), status, faktury: [...(akt.faktury || []), { id: fRef.id, cislo: cisloF, davka }], updatedAt: serverTimestamp() }, { merge: true });
    });
    for (const id of ids) adm[id] = { ...adm[id], skladem: noveSkladem[id] };
    nast.dalsi = (Number(nast.dalsi) || 1) + 1;
    const nov = { ...akt, polozky: polNove, status, faktury: [...(akt.faktury || []), { id: fRef.id, cislo: cisloF, davka }] };
    obj[obj.findIndex(x => x.id === akt.id)] = nov; nedodane(); editor(nov);
    zprava($('#eMsg'), `Faktura ${cisloF} vystavena (${kc2(v.kUhrade)} Kč s DPH) a ${fPol.filter(p => p.productId).length} položek odepsáno ze skladu.${status === 'castecne' ? ' Zbytek zůstává v nedodaných.' : ''}`, 'ok');
    document.dispatchEvent(new CustomEvent('faktura-vystavena', { detail: fRef.id }));
    const f = (await getDoc(fRef)).data();
    tiskFaktury({ id: fRef.id, ...f });
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}

// ---------- potvrzení objednávky a e-mail ----------
async function tiskPotvrzeni(o) {
  const z = o.zakaznik || {}, bez = soucet(o.polozky || []), sazba = (nast?.sazba ?? 21) / 100;
  const w = open('', '_blank');
  if (!w) return alert('Prohlížeč zablokoval nové okno. Povolte prosím vyskakovací okna pro agrifim.cz.');
  w.document.write('<p style="font:14px Arial;margin:24px">Připravuji potvrzení…</p>');
  const foto = await fotkyProTisk(o.polozky);
  w.document.open();
  w.document.write(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>Potvrzení objednávky ${esc(o.cislo)}</title>
<style>
@page{size:A4;margin:16mm}body{font:12px/1.5 Inter,Arial,sans-serif;color:#1d2025;margin:0}
.top{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #ec7a1c;padding-bottom:12px;margin-bottom:18px}
.top img{height:58px}h1{font:800 22px Montserrat,Arial,sans-serif;margin:0 0 4px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:18px}.cols h3{font:700 11px Arial;text-transform:uppercase;letter-spacing:.05em;color:#5b6068;margin:0 0 4px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;color:#5b6068;border-bottom:2px solid #d9d6d1;padding:6px}td{padding:6px;border-bottom:1px solid #e2e0dc}
.r{text-align:right;white-space:nowrap}.sum td{border:0;padding:3px 6px}.sum .big td{font-weight:800;font-size:14px;border-top:2px solid #1d2025;padding-top:8px}
.note{margin-top:18px;padding:10px 12px;background:#f4f3f0;border-radius:6px}.foot{margin-top:28px;color:#5b6068;font-size:11px}
@media screen{body{max-width:800px;margin:24px auto;padding:0 16px}.print{position:fixed;top:12px;right:12px;font:700 14px Arial;background:#ec7a1c;border:0;border-radius:6px;padding:10px 16px;cursor:pointer}}
@media print{.print{display:none}}
${TISK_CSS}</style></head><body>
<button class="print" onclick="print()">Tisk / uložit jako PDF</button>
<div class="top"><img src="${location.origin}/img/agrifim-logo-doklad.png" alt="AGRIFIM"><div style="text-align:right"><h1>Potvrzení objednávky</h1><div>Číslo <b>${esc(o.cislo)}</b> · přijata ${esc(czDatum(o.datum))}${o.termin ? `<br>požadovaný termín <b>${esc(czDatum(o.termin))}</b>` : ''}</div></div></div>
<div class="cols">
  <div><h3>Dodavatel</h3><b>${FIRMA.nazev}</b> – divize AGRIFIM<br>${FIRMA.ulice}, ${FIRMA.psc} ${FIRMA.mesto}<br>IČO ${FIRMA.ico}, DIČ ${FIRMA.dic}<br>agrifim.cz · ${KONTAKT_EMAIL} · ${FIRMA.telefon}</div>
  <div><h3>Odběratel</h3><b>${esc(z.firma)}</b><br>${esc(z.ulice || '')}${z.ulice ? '<br>' : ''}${esc([z.psc, z.mesto].filter(Boolean).join(' '))}${z.ico ? '<br>IČO ' + esc(z.ico) : ''}${z.dic ? ', DIČ ' + esc(z.dic) : ''}${o.objednal ? '<br>Objednal: ' + esc(o.objednal) : ''}</div>
</div>
<table><thead><tr><th></th><th>Kód</th><th>Položka</th><th class="r">Množství</th><th class="r">Cena/j. bez DPH</th><th class="r">Celkem bez DPH</th></tr></thead><tbody>
${(o.polozky || []).map(p => `<tr>${tiskFoto(foto, p.productId)}<td>${esc(p.kod || p.skladoveCislo || '')}</td><td>${esc(p.nazev)}${Number(p.sleva) ? `<br><small style="color:#5b6068">sleva ${kc2(p.sleva)} % z ${kc2(p.cenaKatalog)} Kč</small>` : ''}</td><td class="r">${mn(p.mnozstvi)} ${esc(p.jednotka || 'ks')}</td><td class="r">${kc2(p.cena)} Kč</td><td class="r">${kc2(p.mnozstvi * p.cena)} Kč</td></tr>`).join('')}
</tbody></table>
<table class="sum" style="width:auto;margin-left:auto;margin-top:10px">
<tr><td>Celkem bez DPH</td><td class="r">${kc2(bez)} Kč</td></tr><tr><td>DPH ${Math.round(sazba * 100)} %</td><td class="r">${kc2(bez * sazba)} Kč</td></tr>
<tr class="big"><td>Celkem s DPH</td><td class="r">${kc2(bez * (1 + sazba))} Kč</td></tr></table>
<div class="note">Doprava: ${esc(DOPRAVA[o.doprava] || '')}. Osobní odběr: sklad FIMAS, ${FIRMA.ulice}, ${FIRMA.mesto}, Po–Pá 7–15.</div>
${o.poznamka ? `<div class="note">${esc(o.poznamka).replace(/\n/g, '<br>')}</div>` : ''}
<div class="foot">Děkujeme za objednávku. Dotazy rádi zodpovíme na ${KONTAKT_EMAIL} nebo ${FIRMA.telefon}.</div>
</body></html>`);
  w.document.close();
}

function mail(o) {
  const z = o.zakaznik || {};
  const radky = (o.polozky || []).map(p => `- ${p.kod ? p.kod + ' ' : ''}${p.nazev}: ${mn(p.mnozstvi)} ${p.jednotka || 'ks'} á ${kc2(p.cena)} Kč bez DPH${zbyva(p) && p.dodano ? ` (dodáno ${mn(p.dodano)})` : ''}`).join('\n');
  const text = `Dobrý den,\n\npotvrzujeme Vaši objednávku ${o.cislo} ze dne ${czDatum(o.datum)}:\n\n${radky}\n\nCelkem bez DPH: ${kc2(soucet(o.polozky || []))} Kč\n` +
    `${o.termin ? `Termín: ${czDatum(o.termin)}\n` : ''}Doprava: ${DOPRAVA[o.doprava] || ''}\n${o.poznamka ? `\n${o.poznamka}\n` : ''}\nS pozdravem\nAGRIFIM – FIMAS s.r.o.\n${KONTAKT_EMAIL} · ${FIRMA.telefon}`;
  location.href = `mailto:${encodeURIComponent(z.email || '')}?subject=${encodeURIComponent('Potvrzení objednávky ' + o.cislo + ' – AGRIFIM')}&body=${encodeURIComponent(text)}`;
}
