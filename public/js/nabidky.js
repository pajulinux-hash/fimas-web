// Nabídky a fixní ceny zákazníků agrifim.cz
// offers/{id} = { cislo, customerUid, zakaznik{...}, polozky[{productId,kod,nazev,jednotka,mnozstvi,cena}], celkem,
//                 platnostDo, fixDo, poznamka, status: koncept|odeslana|prijata|odmitnuta, zafixovano, createdAt, sentAt, respondedAt }
// customerPrices/{uid}/items/{productId} = { price, validFrom, validTo, offerId?, offerCislo?, updatedAt }
import {
  db, esc, kc, chyba, TYPY, KATEGORIE, nazevKat,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp, writeBatch, addDoc
} from './fb.js';
import { sNahledem, fotkyProTisk, TISK_CSS, tiskFoto } from './nahledy.js';

export const DPH = 0.21;
export const STAVY = {
  koncept: '<span class="badge no">koncept</span>',
  odeslana: '<span class="badge wait">odeslaná</span>',
  prijata: '<span class="badge ok">přijatá</span>',
  odmitnuta: '<span class="badge no">odmítnutá</span>'
};
const dnes = () => new Date().toISOString().slice(0, 10);
const zaDni = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
export const czDatum = iso => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('cs-CZ') : '';
const cislo = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const kc2 = n => (Number(n) || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Kč';
export const soucet = polozky => polozky.reduce((s, p) => s + (Number(p.mnozstvi) || 0) * (Number(p.cena) || 0), 0);
export const platnaFix = v => v?.price != null && (!v.validFrom || v.validFrom <= dnes()) && (!v.validTo || v.validTo >= dnes());

// ---------- Tisk / PDF (admin i zákazník) ----------
export async function tisk(o) {
  const z = o.zakaznik || {}, bez = soucet(o.polozky || []), dph = bez * DPH;
  const w = open('', '_blank');
  if (!w) return alert('Prohlížeč zablokoval nové okno. Povolte prosím vyskakovací okna pro agrifim.cz.');
  w.document.write('<p style="font:14px Arial;margin:24px">Připravuji nabídku…</p>');
  const foto = await fotkyProTisk(o.polozky);
  w.document.open();
  w.document.write(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>Nabídka ${esc(o.cislo)}</title>
<style>
@page{size:A4;margin:16mm}body{font:12px/1.5 Inter,Arial,sans-serif;color:#1d2025;margin:0}
.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #ec7a1c;padding-bottom:12px;margin-bottom:18px}
.top img{height:54px}h1{font:800 italic 24px Montserrat,Arial,sans-serif;margin:0 0 4px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:18px}.cols h3{font:700 11px Arial;text-transform:uppercase;letter-spacing:.05em;color:#5b6068;margin:0 0 4px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;color:#5b6068;border-bottom:2px solid #d9d6d1;padding:6px}td{padding:6px;border-bottom:1px solid #e2e0dc}
.r{text-align:right;white-space:nowrap}.sum td{border:0;padding:3px 6px}.sum .big td{font-weight:800;font-size:14px;border-top:2px solid #1d2025;padding-top:8px}
.note{margin-top:18px;padding:10px 12px;background:#f4f3f0;border-radius:6px}.foot{margin-top:28px;color:#5b6068;font-size:11px}
@media screen{body{max-width:800px;margin:24px auto;padding:0 16px}.print{position:fixed;top:12px;right:12px;font:700 14px Arial;background:#ec7a1c;border:0;border-radius:6px;padding:10px 16px;cursor:pointer}}
@media print{.print{display:none}}${TISK_CSS}
</style></head><body>
<button class="print" onclick="print()">Tisk / uložit jako PDF</button>
<div class="top"><div><h1>Cenová nabídka</h1><div>Číslo <b>${esc(o.cislo)}</b> · vystavena ${esc(czDatum(o.datum))}${o.platnostDo ? ` · platí do <b>${esc(czDatum(o.platnostDo))}</b>` : ''}</div></div>
<img src="${location.origin}/logo-light.png" alt="AGRIFIM" style="background:#23262b;padding:6px 10px;border-radius:6px"></div>
<div class="cols">
  <div><h3>Dodavatel</h3><b>FIMAS s.r.o.</b> – divize AGRIFIM<br>Žďárská 424, 592 14 Nové Veselí<br>IČO 26231646, DIČ CZ26231646<br>agrifim.cz · agrifim@fimas.cz · +420 566 667 470</div>
  <div><h3>Odběratel</h3><b>${esc(z.firma)}</b><br>${esc(z.ulice || '')}${z.ulice ? '<br>' : ''}${esc([z.psc, z.mesto].filter(Boolean).join(' '))}${z.ico ? '<br>IČO ' + esc(z.ico) : ''}${z.dic ? ', DIČ ' + esc(z.dic) : ''}${z.jmeno ? '<br>' + esc(z.jmeno) : ''}</div>
</div>
<table><thead><tr><th></th><th>Kód</th><th>Položka</th><th class="r">Množství</th><th class="r">Cena/j. bez DPH</th><th class="r">Celkem bez DPH</th></tr></thead><tbody>
${(o.polozky || []).map(p => `<tr>${tiskFoto(foto, p.productId)}<td>${esc(p.kod)}</td><td>${esc(p.nazev)}</td><td class="r">${esc(p.mnozstvi)} ${esc(p.jednotka || 'ks')}</td><td class="r">${kc2(p.cena)}</td><td class="r">${kc2(p.mnozstvi * p.cena)}</td></tr>`).join('')}
</tbody></table>
<table class="sum" style="width:auto;margin-left:auto;margin-top:10px">
<tr><td>Celkem bez DPH</td><td class="r">${kc2(bez)}</td></tr><tr><td>DPH ${DPH * 100} %</td><td class="r">${kc2(dph)}</td></tr>
<tr class="big"><td>Celkem s DPH</td><td class="r">${kc2(bez + dph)}</td></tr></table>
${o.fixDo ? `<div class="note">Ceny uvedené v nabídce pro vás po přijetí zafixujeme do ${esc(czDatum(o.fixDo))}.</div>` : ''}
${o.poznamka ? `<div class="note">${esc(o.poznamka).replace(/\n/g, '<br>')}</div>` : ''}
<div class="foot">Nabídku můžete přijmout ve svém zákaznickém účtu na agrifim.cz nebo odpovědí na agrifim@fimas.cz. Ceny jsou uvedeny v Kč.</div>
</body></html>`);
  w.document.close();
}

// ---------- Administrace nabídek ----------
let root, zak = [], produkty = [], ceniky = {}, nabidky = [], akt = null;
const $ = s => root.querySelector(s);
const zprava = (el, t, typ = '') => { el.className = 'msg ' + typ; el.textContent = t; };

export async function nactiKatalog() {
  // admin: ceny bere z productAdmin (i ty, které se zákazníkům nezobrazují), záložně ze zveřejněných ceníků
  const [p, a, ...c] = await Promise.all([getDocs(collection(db, 'products')), getDocs(collection(db, 'productAdmin')), ...KATEGORIE.map(k => getDoc(doc(db, 'priceLists', k)))]);
  const adm = Object.fromEntries(a.docs.map(d => [d.id, d.data().ceny || {}]));
  const ceniky = Object.fromEntries(KATEGORIE.map((k, i) => [k, { ...(c[i].data()?.prices || {}) }]));
  for (const [id, cn] of Object.entries(adm)) for (const k of KATEGORIE) if (cn[k] != null) ceniky[k][id] = cn[k];
  return {
    produkty: p.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.kod).localeCompare(String(b.kod), 'cs', { numeric: true })),
    ceniky
  };
}

export async function initNabidky(el, zakaznici, otevritPro) {
  root = el; zak = zakaznici;
  root.innerHTML = `
    <div class="row" style="margin-bottom:14px">
      <div><label for="nF" class="sr">Stav</label><select id="nF"><option value="">Všechny nabídky</option><option value="koncept">Koncepty</option><option value="odeslana">Odeslané</option><option value="prijata">Přijaté</option><option value="odmitnuta">Odmítnuté</option></select></div>
      <div style="flex:1;min-width:200px"><label for="nQ" class="sr">Hledat</label><input id="nQ" type="search" placeholder="Hledat číslo nabídky nebo zákazníka"></div>
      <button class="btn" id="nNova" type="button">Nová nabídka</button>
    </div>
    <div class="msg" id="nInfo" style="margin-bottom:14px"></div>
    <div class="card scroll"><table><thead><tr><th>Číslo</th><th>Zákazník</th><th>Vystavena</th><th>Platí do</th><th class="r">Bez DPH</th><th>Stav</th></tr></thead><tbody id="nTab"></tbody></table>
    <p class="muted" id="nPrazdne" hidden>Zatím žádné nabídky.</p></div>
    <div class="card stack" id="nDet" style="margin-top:20px" hidden></div>`;
  $('#nF').onchange = tabulka; $('#nQ').oninput = tabulka;
  $('#nNova').onclick = () => editor({ status: 'koncept', polozky: [], datum: dnes(), platnostDo: zaDni(30), fixDo: '' });
  $('#nTab').addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) editor(nabidky.find(n => n.id === tr.dataset.id)); });
  $('#nTab').addEventListener('keydown', e => { const tr = e.target.closest('tr'); if (tr && e.key === 'Enter') editor(nabidky.find(n => n.id === tr.dataset.id)); });
  try {
    const [k, o] = await Promise.all([nactiKatalog(), getDocs(collection(db, 'offers'))]);
    produkty = k.produkty; ceniky = k.ceniky;
    nabidky = o.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.cislo).localeCompare(String(a.cislo), 'cs', { numeric: true }));
  } catch (err) { zprava($('#nInfo'), chyba(err), 'err'); return; }
  tabulka();
  if (otevritPro) novaPro(otevritPro);
}
export function novaPro(uid) { if (!root) return false; $('#nNova').onclick(); $('#oZak').value = uid; $('#oZak').dispatchEvent(new Event('change')); return true; }

function tabulka() {
  const f = $('#nF').value, q = $('#nQ').value.trim().toLowerCase();
  const rows = nabidky.filter(n => (!f || n.status === f) && (!q || [n.cislo, n.zakaznik?.firma, n.zakaznik?.ico].join(' ').toLowerCase().includes(q)));
  $('#nPrazdne').hidden = rows.length > 0;
  const k = nabidky.filter(n => n.status === 'prijata' && !n.zafixovano && n.fixDo).length;
  zprava($('#nInfo'), k ? `${k} přijatých nabídek čeká na zafixování cen. Otevřete je a klikněte na „Zafixovat ceny“.` : '', k ? 'ok' : '');
  $('#nTab').innerHTML = rows.map(n => `<tr data-id="${esc(n.id)}" tabindex="0" aria-selected="${n.id === akt?.id}"><td><b>${esc(n.cislo)}</b></td><td>${esc(n.zakaznik?.firma || '')}</td>
    <td>${esc(czDatum(n.datum))}</td><td>${esc(czDatum(n.platnostDo))}</td><td class="r" style="white-space:nowrap">${kc(soucet(n.polozky || []))}</td><td>${STAVY[n.status] || ''}${n.zafixovano ? ' <span class="badge ok">zafixováno</span>' : ''}${n.status === 'odeslana' ? (n.zobrazenoAt ? ` <small class="muted">zobrazil ${esc(n.zobrazenoAt.toDate?.().toLocaleDateString('cs-CZ') || '')}</small>` : ' <small class="muted">zatím neotevřel</small>') : ''}</td></tr>`).join('');
}

function dalsiCislo() {
  const rok = new Date().getFullYear(), pref = `N${rok}-`;
  const max = Math.max(0, ...nabidky.map(n => String(n.cislo || '')).filter(c => c.startsWith(pref)).map(c => Number(c.slice(pref.length)) || 0));
  return pref + String(max + 1).padStart(3, '0');
}

// cena pro zákazníka: platná fixní cena > ceník jeho kategorie
async function cenaPro(uid, productId) {
  const z = zak.find(x => x.uid === uid);
  try { const f = (await getDoc(doc(db, 'customerPrices', uid, 'items', productId))).data(); if (platnaFix(f)) return { cena: f.price, zdroj: 'fixní' }; } catch {}
  const g = z?.approval?.priceGroup;
  if (g && ceniky[g]?.[productId] != null) return { cena: ceniky[g][productId], zdroj: 'kategorie ' + nazevKat(g) };
  return { cena: null, zdroj: '' };
}

function editor(o) {
  akt = { ...o, polozky: (o.polozky || []).map(p => ({ ...p })) };
  tabulka();
  const det = $('#nDet'); det.hidden = false;
  const zamceno = o.status === 'prijata' || o.status === 'odmitnuta';
  det.innerHTML = `
    <div class="row" style="justify-content:space-between"><h2>${o.id ? 'Nabídka ' + esc(o.cislo) : 'Nová nabídka'} ${STAVY[o.status] || ''}</h2>
      <button class="btn ghost small" type="button" id="oZav">Zavřít</button></div>
    <div class="grid2" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div style="grid-column:span 2"><label for="oZak">Zákazník</label><select id="oZak" ${o.id ? 'disabled' : ''}><option value="">– vyberte –</option>${zak.filter(z => z.approval?.approved || z.uid === o.customerUid).map(z => `<option value="${esc(z.uid)}"${z.uid === o.customerUid ? ' selected' : ''}>${esc(z.firma)} (${esc(z.approval?.priceGroup || '–')})</option>`).join('')}</select></div>
      <div><label for="oPla">Nabídka platí do</label><input id="oPla" type="date" value="${esc(o.platnostDo || '')}"></div>
      <div><label for="oFix">Po přijetí zafixovat ceny do <small>(prázdné = nefixovat)</small></label><input id="oFix" type="date" value="${esc(o.fixDo || '')}"></div>
    </div>
    <div class="scroll"><table><thead><tr><th>Produkt</th><th class="r">Množství</th><th class="r">Cena/j. bez DPH</th><th class="r">Celkem</th><th></th></tr></thead><tbody id="oPol"></tbody>
    <tfoot><tr><td colspan="3" class="r"><b>Celkem bez DPH</b></td><td class="r" id="oSum"></td><td></td></tr></tfoot></table></div>
    <div class="row"><div style="flex:1;min-width:240px"><label for="oAdd" class="sr">Přidat produkt</label><input id="oAdd" list="oList" placeholder="Přidat produkt: začněte psát kód nebo název…"><datalist id="oList">${produkty.map(p => `<option value="${esc(p.kod)} – ${esc(p.nazev)}">`).join('')}</datalist></div>
      <button class="btn ghost" type="button" id="oAddBtn">Přidat</button></div>
    <div><label for="oPoz">Poznámka pro zákazníka</label><textarea id="oPoz">${esc(o.poznamka || '')}</textarea></div>
    <div class="msg" role="status" id="oMsg"></div>
    <div class="row">
      ${zamceno ? '' : '<button class="btn ghost" type="button" id="oUloz">Uložit koncept</button><button class="btn" type="button" id="oOdes">Uložit a zpřístupnit zákazníkovi</button>'}
      ${o.id ? '<button class="btn ghost" type="button" id="oTisk">Tisk / PDF</button><button class="btn ghost" type="button" id="oMail">E-mail zákazníkovi</button>' : ''}
      ${o.status === 'prijata' && o.fixDo && !o.zafixovano ? '<button class="btn" type="button" id="oFixBtn">Zafixovat ceny</button>' : ''}
      ${o.status === 'prijata' ? '<button class="btn ghost" type="button" id="oObjBtn">Vytvořit objednávku</button>' : ''}
      ${o.id && o.status === 'koncept' ? '<button class="btn ghost" type="button" id="oDel">Smazat</button>' : ''}
    </div>
    ${o.status === 'odeslana' ? '<p class="muted" style="margin:0">Zákazník nabídku vidí ve svém účtu a může ji přijmout nebo odmítnout. Úpravou se nabídka znovu zpřístupní v novém znění.</p>' : ''}
    ${o.zafixovano ? `<p class="muted" style="margin:0">Ceny jsou zákazníkovi zafixované do ${esc(czDatum(o.fixDo))}.</p>` : ''}`;
  if (zamceno) det.querySelectorAll('input,select,textarea').forEach(x => x.disabled = true);
  polozky(zamceno);
  $('#oZav').onclick = () => { det.hidden = true; akt = null; tabulka(); };
  $('#oZak').onchange = async () => { for (const p of akt.polozky) { const c = await cenaPro($('#oZak').value, p.productId); if (c.cena != null) { p.cena = c.cena; p.zdroj = c.zdroj; } } polozky(); };
  const pridat = async () => {
    const v = $('#oAdd').value.trim(), kod = v.split(' – ')[0];
    const p = produkty.find(x => x.kod === kod) || produkty.find(x => `${x.kod} – ${x.nazev}`.toLowerCase() === v.toLowerCase());
    if (!p) return zprava($('#oMsg'), 'Produkt nenalezen. Vyberte ho ze seznamu.', 'err');
    zprava($('#oMsg'), '');
    if (akt.polozky.some(x => x.productId === p.id)) { akt.polozky.find(x => x.productId === p.id).mnozstvi++; }
    else { const c = await cenaPro($('#oZak').value, p.id); akt.polozky.push({ productId: p.id, kod: p.kod, nazev: p.nazev, jednotka: p.jednotka || 'ks', mnozstvi: 1, cena: c.cena ?? 0, zdroj: c.zdroj || 'zadejte cenu' }); }
    $('#oAdd').value = ''; polozky(); $('#oAdd').focus();
  };
  $('#oAddBtn') && ($('#oAddBtn').onclick = pridat);
  $('#oAdd').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pridat(); } });
  $('#oUloz') && ($('#oUloz').onclick = e => ulozit(e.target, 'koncept'));
  $('#oOdes') && ($('#oOdes').onclick = e => ulozit(e.target, 'odeslana'));
  $('#oTisk') && ($('#oTisk').onclick = () => tisk(akt));
  $('#oMail') && ($('#oMail').onclick = () => mail(akt));
  $('#oFixBtn') && ($('#oFixBtn').onclick = e => zafixovat(e.target, akt));
  $('#oObjBtn') && ($('#oObjBtn').onclick = () => document.dispatchEvent(new CustomEvent('objednavka-z-nabidky', { detail: akt })));
  $('#oDel') && ($('#oDel').onclick = smazat);
  det.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function polozky(zamceno = akt.status === 'prijata' || akt.status === 'odmitnuta') {
  const tb = $('#oPol');
  tb.innerHTML = akt.polozky.length ? akt.polozky.map((p, i) => `<tr style="cursor:default"><td>${sNahledem(p.productId, `<b>${esc(p.kod)}</b> ${esc(p.nazev)}${p.zdroj ? `<br><small class="muted">${esc(p.zdroj)}</small>` : ''}`)}</td>
    <td class="r"><input data-i="${i}" data-k="mnozstvi" type="number" min="0" step="1" value="${esc(p.mnozstvi)}" style="width:90px;min-height:38px" aria-label="Množství" ${zamceno ? 'disabled' : ''}></td>
    <td class="r"><input data-i="${i}" data-k="cena" type="number" min="0" step="0.01" value="${esc(p.cena)}" style="width:130px;min-height:38px" aria-label="Cena za jednotku" ${zamceno ? 'disabled' : ''}></td>
    <td class="r" style="white-space:nowrap">${kc((Number(p.mnozstvi) || 0) * (Number(p.cena) || 0))}</td>
    <td>${zamceno ? '' : `<button class="btn ghost small" type="button" data-del="${i}" aria-label="Odebrat ${esc(p.kod)}">✕</button>`}</td></tr>`).join('')
    : '<tr style="cursor:default"><td colspan="5" class="muted">Zatím žádné položky. Přidejte produkt níže.</td></tr>';
  $('#oSum').textContent = kc(soucet(akt.polozky));
  tb.querySelectorAll('input').forEach(inp => inp.onchange = () => { const p = akt.polozky[inp.dataset.i]; p[inp.dataset.k] = cislo(inp.value) ?? 0; if (inp.dataset.k === 'cena') p.zdroj = 'upraveno ručně'; polozky(); });
  tb.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { akt.polozky.splice(b.dataset.del, 1); polozky(); });
}

async function ulozit(btn, status) {
  const m = $('#oMsg'), uid = $('#oZak').value;
  if (!uid) return zprava(m, 'Vyberte zákazníka.', 'err');
  if (!akt.polozky.length) return zprava(m, 'Přidejte aspoň jednu položku.', 'err');
  if (status === 'odeslana' && akt.polozky.some(p => !(p.cena > 0))) return zprava(m, 'Některá položka nemá cenu.', 'err');
  const z = zak.find(x => x.uid === uid);
  const data = {
    cislo: akt.cislo || dalsiCislo(), customerUid: uid, datum: akt.datum || dnes(),
    zakaznik: { firma: z.firma || '', ico: z.ico || '', dic: z.dic || '', ulice: z.ulice || '', mesto: z.mesto || '', psc: z.psc || '', jmeno: z.jmeno || '', email: z.email || '', priceGroup: z.approval?.priceGroup || null },
    polozky: akt.polozky.map(({ productId, kod, nazev, jednotka, mnozstvi, cena }) => ({ productId, kod, nazev, jednotka, mnozstvi: Number(mnozstvi) || 0, cena: Number(cena) || 0 })),
    celkem: soucet(akt.polozky), platnostDo: $('#oPla').value || null, fixDo: $('#oFix').value || null,
    poznamka: $('#oPoz').value.trim(), status, zafixovano: false, updatedAt: serverTimestamp()
  };
  if (status === 'odeslana') data.sentAt = serverTimestamp();
  btn.disabled = true;
  try {
    const ref = akt.id ? doc(db, 'offers', akt.id) : doc(collection(db, 'offers'));
    if (!akt.id) data.createdAt = serverTimestamp();
    await setDoc(ref, data, { merge: true });
    const nov = { ...akt, ...data, id: ref.id };
    const i = nabidky.findIndex(n => n.id === ref.id); if (i >= 0) nabidky[i] = nov; else nabidky.unshift(nov);
    editor(nov);
    zprava($('#oMsg'), status === 'odeslana' ? 'Uloženo. Zákazník nabídku vidí ve svém účtu. Můžete mu ji poslat i e-mailem.' : 'Koncept uložen.', 'ok');
  } catch (err) { zprava(m, chyba(err), 'err'); btn.disabled = false; }
}

function mail(o) {
  const z = o.zakaznik || {};
  const text = `Dobrý den,\n\nposíláme Vám cenovou nabídku ${o.cislo} na díly AGRIFIM v celkové hodnotě ${kc(soucet(o.polozky))} bez DPH` +
    `${o.platnostDo ? ', platnou do ' + czDatum(o.platnostDo) : ''}.\n\nNabídku najdete po přihlášení ve svém účtu na ${location.origin}/ucet.html, kde ji můžete rovnou přijmout.` +
    `${o.fixDo ? `\nPo přijetí Vám ceny zafixujeme do ${czDatum(o.fixDo)}.` : ''}\n\nS pozdravem\nAGRIFIM – FIMAS s.r.o.`;
  location.href = `mailto:${encodeURIComponent(z.email || '')}?subject=${encodeURIComponent('Cenová nabídka ' + o.cislo + ' – AGRIFIM')}&body=${encodeURIComponent(text)}`;
}

async function zafixovat(btn, o) {
  btn.disabled = true;
  try {
    const b = writeBatch(db);
    for (const p of o.polozky) b.set(doc(db, 'customerPrices', o.customerUid, 'items', p.productId), { price: p.cena, validFrom: dnes(), validTo: o.fixDo, offerId: o.id, offerCislo: o.cislo, kod: p.kod, nazev: p.nazev, updatedAt: serverTimestamp() });
    b.set(doc(db, 'offers', o.id), { zafixovano: true, updatedAt: serverTimestamp() }, { merge: true });
    await b.commit();
    addDoc(collection(db, 'priceHistory'), { zdroj: 'nabídka', offerId: o.id, cislo: o.cislo, customerUid: o.customerUid, polozek: o.polozky.length, fixDo: o.fixDo, at: serverTimestamp() }).catch(() => {});
    o.zafixovano = true; const i = nabidky.findIndex(n => n.id === o.id); nabidky[i] = { ...o };
    editor(o); zprava($('#oMsg'), `Ceny ${o.polozky.length} položek jsou zákazníkovi zafixované do ${czDatum(o.fixDo)}.`, 'ok');
  } catch (err) { zprava($('#oMsg'), chyba(err), 'err'); btn.disabled = false; }
}

async function smazat() {
  if (!confirm(`Smazat koncept nabídky ${akt.cislo}?`)) return;
  try { await deleteDoc(doc(db, 'offers', akt.id)); nabidky = nabidky.filter(n => n.id !== akt.id); $('#nDet').hidden = true; akt = null; tabulka(); }
  catch (err) { zprava($('#oMsg'), chyba(err), 'err'); }
}

// ---------- Fixní ceny v kartě zákazníka ----------
export async function fixniCeny(el, z) {
  el.innerHTML = '<h3>Fixní ceny zákazníka</h3><p class="muted">Načítám…</p>';
  let kat, polozky;
  try {
    [kat, polozky] = await Promise.all([nactiKatalog(), getDocs(collection(db, 'customerPrices', z.uid, 'items'))]);
  } catch (err) { el.innerHTML = `<p class="msg err">${esc(chyba(err))}</p>`; return; }
  let items = polozky.docs.map(d => ({ id: d.id, ...d.data() }));
  const g = z.approval?.priceGroup;
  const kreslit = (msg = '', typ = '') => {
    el.innerHTML = `<h3>Fixní ceny zákazníka <small class="muted">(mají přednost před kategorií${g ? ' ' + esc(nazevKat(g)) : ''})</small></h3>
      ${items.length ? `<div class="scroll"><table><thead><tr><th>Produkt</th><th class="r">Fixní cena</th><th class="r">Kat. ${esc(g ? nazevKat(g) : '–')}</th><th>Platí</th><th></th></tr></thead><tbody>
      ${items.map(it => { const p = kat.produkty.find(x => x.id === it.id); const k = g ? kat.ceniky[g][it.id] : null; return `<tr style="cursor:default"><td><b>${esc(p?.kod || it.kod || it.id)}</b> ${esc(p?.nazev || it.nazev || '')}${it.offerCislo ? `<br><small class="muted">z nabídky ${esc(it.offerCislo)}</small>` : ''}</td>
        <td class="r" style="white-space:nowrap">${kc(it.price)}</td><td class="r muted" style="white-space:nowrap">${k != null ? kc(k) : '–'}</td>
        <td style="white-space:nowrap">${it.validFrom ? esc(czDatum(it.validFrom)) : ''} – ${it.validTo ? esc(czDatum(it.validTo)) : 'bez omezení'}${platnaFix(it) ? '' : ' <span class="badge no">neplatí</span>'}</td>
        <td><button class="btn ghost small" type="button" data-del="${esc(it.id)}" aria-label="Zrušit fixní cenu">✕</button></td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted" style="margin:0">Zatím žádné fixní ceny.</p>'}
      <div class="grid2" style="grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr));align-items:end">
        <div><label for="xP">Produkt</label><input id="xP" list="xList" placeholder="Kód nebo název"><datalist id="xList">${kat.produkty.map(p => `<option value="${esc(p.kod)} – ${esc(p.nazev)}">`).join('')}</datalist></div>
        <div><label for="xC">Cena bez DPH</label><input id="xC" type="number" min="0" step="0.01"></div>
        <div><label for="xD">Platí do</label><input id="xD" type="date"></div>
        <div><button class="btn" type="button" id="xAdd">Přidat</button></div>
      </div>
      <div class="msg" role="status" id="xMsg"></div>
      <div class="row"><button class="btn ghost small" type="button" id="xNab">Vytvořit nabídku pro zákazníka</button></div>`;
    if (msg) zprava(el.querySelector('#xMsg'), msg, typ);
    el.querySelector('#xP').onchange = () => { const p = najdi(el.querySelector('#xP').value); if (p && g && kat.ceniky[g][p.id] != null && !el.querySelector('#xC').value) el.querySelector('#xC').placeholder = 'kat. ' + g + ': ' + kat.ceniky[g][p.id]; };
    el.querySelector('#xAdd').onclick = async () => {
      const p = najdi(el.querySelector('#xP').value), c = cislo(el.querySelector('#xC').value);
      if (!p) return zprava(el.querySelector('#xMsg'), 'Vyberte produkt ze seznamu.', 'err');
      if (!(c > 0)) return zprava(el.querySelector('#xMsg'), 'Zadejte cenu.', 'err');
      const d = { price: c, validFrom: dnes(), validTo: el.querySelector('#xD').value || null, kod: p.kod, nazev: p.nazev, updatedAt: serverTimestamp() };
      try {
        await setDoc(doc(db, 'customerPrices', z.uid, 'items', p.id), d);
        addDoc(collection(db, 'priceHistory'), { zdroj: 'fixní cena', customerUid: z.uid, productId: p.id, kod: p.kod, price: c, validTo: d.validTo, at: serverTimestamp() }).catch(() => {});
        items = items.filter(x => x.id !== p.id).concat({ id: p.id, ...d }); kreslit('Fixní cena uložena.', 'ok');
      } catch (err) { zprava(el.querySelector('#xMsg'), chyba(err), 'err'); }
    };
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      try { await deleteDoc(doc(db, 'customerPrices', z.uid, 'items', b.dataset.del)); items = items.filter(x => x.id !== b.dataset.del); kreslit('Fixní cena zrušena.', 'ok'); }
      catch (err) { zprava(el.querySelector('#xMsg'), chyba(err), 'err'); }
    });
    el.querySelector('#xNab').onclick = () => el.dispatchEvent(new CustomEvent('nova-nabidka', { bubbles: true, detail: z.uid }));
  };
  const najdi = v => { v = v.trim(); const kod = v.split(' – ')[0]; return kat.produkty.find(x => x.kod === kod) || kat.produkty.find(x => x.kod.toLowerCase() === v.toLowerCase()); };
  kreslit();
}
