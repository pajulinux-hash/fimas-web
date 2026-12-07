// Nákupní seznamy zákazníka podle strojů: shoppingLists/{uid}/seznamy/{id} = { nazev, znacka, typ, poznamka, polozky[{productId, mnozstvi}], createdAt, updatedAt }
// Zákazník si pro každý svůj stroj uloží díly, které pravidelně kupuje, a příště je jen objedná (nemusí je znovu hledat).
import {
  db, esc, ZNACKY, doc, getDocs, setDoc, deleteDoc, collection, serverTimestamp
} from './fb.js';
import {
  nactiProdukty, nactiCeny, pasujeNaStroj, bezDiak, kcZ, strojeText, oemText, objednatSeznam, formularObjednavky
} from './zakaznik.js';
import { sNahledem, nahled } from './nahledy.js';

const MAX_POLOZEK = 300;
const jednotka = p => p?.jednotka || 'ks';
const nazevStroje = s => [s.znacka, s.typ].filter(Boolean).join(' ');

// ---------- data ----------
export async function mojeSeznamy(uid) {
  try {
    const s = await getDocs(collection(db, 'shoppingLists', uid, 'seznamy'));
    return s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.nazev).localeCompare(String(b.nazev), 'cs'));
  } catch { return []; }
}
async function ulozSeznam(uid, s) {
  const ref = s.id ? doc(db, 'shoppingLists', uid, 'seznamy', s.id) : doc(collection(db, 'shoppingLists', uid, 'seznamy'));
  const data = {
    nazev: (s.nazev || nazevStroje(s) || 'Nákupní seznam').slice(0, 80), znacka: s.znacka || '', typ: (s.typ || '').slice(0, 80), poznamka: (s.poznamka || '').slice(0, 500),
    polozky: (s.polozky || []).filter(x => x.productId && Number(x.mnozstvi) > 0).slice(0, MAX_POLOZEK).map(x => ({ productId: x.productId, mnozstvi: Number(x.mnozstvi) })),
    updatedAt: serverTimestamp()
  };
  if (!s.id) data.createdAt = serverTimestamp();
  await setDoc(ref, data, { merge: true });
  return { ...s, ...data, id: ref.id };
}
export async function pridatPolozku(uid, seznam, productId, mnozstvi = 1) {
  const pol = [...(seznam.polozky || [])];
  const x = pol.find(q => q.productId === productId);
  if (x) x.mnozstvi = Number(x.mnozstvi) + Number(mnozstvi); else pol.push({ productId, mnozstvi: Number(mnozstvi) });
  return ulozSeznam(uid, { ...seznam, polozky: pol });
}
export async function novySeznam(uid, s) { return ulozSeznam(uid, s); }

// ---------- formulář nového seznamu (stroj) ----------
function formStroje(s = {}) {
  const jina = s.znacka && !ZNACKY.includes(s.znacka);
  return `<div class="grid2">
    <div><label>Značka stroje<select data-f="znacka"><option value="">– vyberte –</option>${ZNACKY.map(z => `<option${z === s.znacka ? ' selected' : ''}>${esc(z)}</option>`).join('')}<option value="_jina"${jina ? ' selected' : ''}>Jiná značka…</option></select></label>
      <input data-f="znackaJina" placeholder="Napište značku" value="${jina ? esc(s.znacka) : ''}" ${jina ? '' : 'hidden'} style="margin-top:6px"></div>
    <div><label>Typ stroje<input data-f="typ" value="${esc(s.typ || '')}" placeholder="např. Terrano 4 FX, Juwel 8"></label></div>
    <div class="full"><label>Název seznamu <small>(nepovinné, např. „Horsch na Horním poli“)</small><input data-f="nazev" value="${esc(s.nazev || '')}" maxlength="80"></label></div>
  </div>`;
}
function ctiStroj(el) {
  const z = el.querySelector('[data-f=znacka]').value;
  return { znacka: z === '_jina' ? el.querySelector('[data-f=znackaJina]').value.trim() : z, typ: el.querySelector('[data-f=typ]').value.trim(), nazev: el.querySelector('[data-f=nazev]').value.trim() };
}
function napojStroj(el) {
  const sel = el.querySelector('[data-f=znacka]'), jina = el.querySelector('[data-f=znackaJina]');
  sel.onchange = () => { jina.hidden = sel.value !== '_jina'; if (!jina.hidden) jina.focus(); };
}

// ---------- karta „Nákupní seznamy“ v účtu zákazníka ----------
export async function initSeznamy(box, user) {
  let seznamy = [], produkty = [], ceny = null, otevreny = null;
  const zprava = (t, typ = '') => { const m = box.querySelector('[data-m]'); if (m) { m.className = 'msg ' + typ; m.textContent = t; } };
  const P = id => produkty.find(p => p.id === id);
  box.innerHTML = '<h2>Nákupní seznamy podle strojů</h2><p class="muted">Načítám…</p>';
  [seznamy, produkty, ceny] = await Promise.all([mojeSeznamy(user.uid), nactiProdukty(), nactiCeny(user)]);
  const h = location.hash.match(/^#seznam=(.+)$/); if (h) otevreny = decodeURIComponent(h[1]);
  prehled();

  function prehled() {
    const s = seznamy.find(x => x.id === otevreny);
    if (s) return detail(s);
    otevreny = null;
    box.innerHTML = `<div class="row" style="justify-content:space-between"><h2>Nákupní seznamy podle strojů</h2><button class="btn small" type="button" data-a="novy">+ Nový seznam</button></div>
      <p class="muted" style="margin:0">Pro každý svůj stroj si uložte díly, které měníte, i s počty kusů. Příště je nemusíte hledat: seznam otevřete, upravíte počty a jedním kliknutím objednáte.</p>
      <div data-novy></div><div class="msg" role="status" data-m></div>
      ${seznamy.length ? `<ul class="lists">${seznamy.map(x => {
        const ks = (x.polozky || []).length;
        return `<li><a href="#seznam=${encodeURIComponent(x.id)}" data-open="${esc(x.id)}"><b>${esc(x.nazev)}</b><small class="muted">${esc(nazevStroje(x) || 'bez stroje')} · ${ks} ${ks === 1 ? 'díl' : ks > 1 && ks < 5 ? 'díly' : 'dílů'}</small></a></li>`;
      }).join('')}</ul>` : '<p class="muted" style="margin:0">Zatím nemáte žádný seznam. Začněte tlačítkem „Nový seznam“ a vyberte svůj stroj, díly, které na něj pasují, vám nabídneme.</p>'}`;
    box.querySelector('[data-a=novy]').onclick = () => formNovy();
    box.querySelectorAll('[data-open]').forEach(a => a.onclick = e => { e.preventDefault(); otevreny = a.dataset.open; history.replaceState(null, '', '#seznam=' + encodeURIComponent(otevreny)); prehled(); });
  }

  function formNovy() {
    const el = box.querySelector('[data-novy]');
    el.innerHTML = `<div class="card stack" style="background:var(--bg)"><h3>Nový nákupní seznam</h3>${formStroje()}
      <label class="check"><input type="checkbox" data-f="predvyplnit" checked><span>Nabídnout díly, které na tento stroj pasují</span></label>
      <div class="row"><button class="btn" type="button" data-a="ulozit">Založit seznam</button><button class="btn ghost" type="button" data-a="zrusit">Zrušit</button></div></div>`;
    napojStroj(el);
    el.querySelector('[data-a=zrusit]').onclick = () => { el.innerHTML = ''; };
    el.querySelector('[data-a=ulozit]').onclick = async e => {
      const s = ctiStroj(el);
      if (!s.znacka && !s.typ && !s.nazev) return zprava('Vyberte značku stroje nebo napište název seznamu.', 'err');
      e.target.disabled = true;
      try {
        const n = await ulozSeznam(user.uid, { ...s, polozky: [] });
        seznamy.push(n); otevreny = n.id; history.replaceState(null, '', '#seznam=' + encodeURIComponent(n.id));
        detail(n, el.querySelector('[data-f=predvyplnit]').checked);
      } catch (err) { zprava('Seznam se nepodařilo uložit: ' + (err?.message || err), 'err'); e.target.disabled = false; }
    };
    el.querySelector('select').focus();
  }

  function detail(s, ukazNavrhy = false) {
    const polozky = (s.polozky || []).map(x => ({ ...x, p: P(x.productId) }));
    const sCenou = polozky.map(x => ({ ...x, c: ceny.cena(x.p) }));
    const celkem = sCenou.reduce((t, x) => t + (x.c ? x.c.c * x.mnozstvi : 0), 0), bezCeny = sCenou.filter(x => x.p && !x.c).length;
    const navrhy = produkty.filter(p => pasujeNaStroj(p, s.znacka, s.typ) && !polozky.some(x => x.productId === p.id));
    box.innerHTML = `<div class="row" style="justify-content:space-between"><h2>${esc(s.nazev)}</h2><a href="#" data-a="zpet">← Všechny seznamy</a></div>
      <p class="muted" style="margin:0">${s.znacka || s.typ ? 'Stroj: <b>' + esc(nazevStroje(s)) + '</b> · ' : ''}${polozky.length} ${polozky.length === 1 ? 'položka' : polozky.length < 5 ? 'položky' : 'položek'}${ceny.stav === 'schvalen' ? '' : ' · ceny uvidíte po schválení účtu'}</p>
      <div class="msg" role="status" data-m></div>
      ${polozky.length ? `<div class="scroll"><table><thead><tr><th>Díl</th><th class="r" style="width:120px">Množství</th>${ceny.stav === 'schvalen' ? '<th class="r">Cena/j.</th><th class="r">Celkem</th>' : ''}<th></th></tr></thead><tbody>
        ${sCenou.map((x, i) => `<tr style="cursor:default"><td>${x.p ? sNahledem(x.p.id, `<a href="/#produkt=${encodeURIComponent(x.p.id)}"><b>${esc(x.p.kod)}</b> ${esc(x.p.nazev)}</a>${x.p.naSklade ?? (x.p.skladem > 0) ? ' <small style="color:var(--ok)">skladem</small>' : ''}`) : '<span class="muted">Díl už v nabídce není</span>'}</td>
          <td class="r"><input type="number" min="1" step="1" inputmode="numeric" value="${esc(x.mnozstvi)}" data-q="${i}" aria-label="Množství" style="width:90px;min-height:38px;text-align:right"> <small>${esc(jednotka(x.p))}</small></td>
          ${ceny.stav === 'schvalen' ? `<td class="r" style="white-space:nowrap">${x.c ? kcZ(x.c.c) + (x.c.fix ? '<br><small class="muted">vaše cena</small>' : '') : '<small class="muted">na dotaz</small>'}</td><td class="r" style="white-space:nowrap">${x.c ? kcZ(x.c.c * x.mnozstvi) : ''}</td>` : ''}
          <td><button class="btn ghost small" type="button" data-del="${i}" aria-label="Odebrat ze seznamu">✕</button></td></tr>`).join('')}
        </tbody>${ceny.stav === 'schvalen' && celkem ? `<tfoot><tr><td colspan="3" class="r"><b>Celkem bez DPH${bezCeny ? ' (bez položek na dotaz)' : ''}</b></td><td class="r" style="white-space:nowrap"><b>${kcZ(celkem)}</b></td><td></td></tr></tfoot>` : ''}</table></div>`
        : '<p class="muted" style="margin:0">Seznam je zatím prázdný. Přidejte díly níže, nebo v e-shopu tlačítkem „Do nákupního seznamu“ u dílu.</p>'}
      <div class="stack">
        <div style="position:relative"><label for="sqAdd">Přidat díl <small>(kód, název, originální číslo nebo stroj)</small></label><input id="sqAdd" type="search" autocomplete="off" placeholder="např. 053090, dláto, Terrano">
          <div class="sug" data-sug hidden></div></div>
        ${navrhy.length ? `<details${ukazNavrhy ? ' open' : ''}><summary style="cursor:pointer;font:600 15px Montserrat,sans-serif">Díly, které pasují na ${esc(nazevStroje(s))} (${navrhy.length})</summary>
          <ul class="sugl">${navrhy.map(p => `<li>${nahled(p.id)}<span style="flex:1"><b>${esc(p.kod)}</b> ${esc(p.nazev)}<br><small class="muted">${esc(strojeText(p.stroje))}</small></span><button class="btn ghost small" type="button" data-add="${esc(p.id)}">Přidat</button></li>`).join('')}</ul>
          ${navrhy.length > 1 ? `<button class="btn ghost small" type="button" data-a="pridatVse">Přidat všechny (${navrhy.length})</button>` : ''}</details>` : ''}
      </div>
      <div class="row">${polozky.some(x => x.p) ? `<button class="btn" type="button" data-a="objednat"${ceny.stav === 'schvalen' ? '' : ' disabled title="Objednávat mohou schválení zákazníci"'}>Objednat seznam</button><button class="btn ghost" type="button" data-a="tisk">Tisk / PDF</button>` : ''}
        <button class="btn ghost" type="button" data-a="upravit">Upravit stroj a název</button><button class="btn ghost" type="button" data-a="smazat">Smazat seznam</button></div>
      <div data-obj></div><div data-upr></div>`;
    const q = (sel) => box.querySelector(sel);
    const uloz = async (zmena, text) => {
      try { const n = await ulozSeznam(user.uid, { ...s, ...zmena }); seznamy = seznamy.map(x => x.id === n.id ? n : x); detail(n); if (text) zprava(text, 'ok'); }
      catch (err) { zprava('Nepodařilo se uložit: ' + (err?.message || err), 'err'); }
    };
    const pridat = (ids, text) => {
      const pol = [...(s.polozky || [])];
      for (const id of ids) if (!pol.some(x => x.productId === id)) { const p = P(id); pol.push({ productId: id, mnozstvi: Math.max(1, Number(p?.minOdber) || 1) }); }
      uloz({ polozky: pol }, text);
    };
    q('[data-a=zpet]').onclick = e => { e.preventDefault(); otevreny = null; history.replaceState(null, '', '#ucet'); prehled(); };
    box.querySelectorAll('[data-q]').forEach(inp => inp.onchange = () => {
      const pol = (s.polozky || []).map(x => ({ ...x })); pol[inp.dataset.q].mnozstvi = Math.max(1, Math.round(Number(inp.value) || 1)); uloz({ polozky: pol });
    });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const pol = (s.polozky || []).filter((_, i) => i !== Number(b.dataset.del)); uloz({ polozky: pol }); });
    box.querySelectorAll('[data-add]').forEach(b => b.onclick = () => pridat([b.dataset.add], `${P(b.dataset.add)?.nazev || 'Díl'} přidán do seznamu.`));
    q('[data-a=pridatVse]')?.addEventListener('click', () => pridat(navrhy.map(p => p.id), `Přidáno ${navrhy.length} ${navrhy.length < 5 ? 'díly' : 'dílů'}.`));
    // hledání dílu
    const inp = q('#sqAdd'), sug = q('[data-sug]');
    inp.oninput = () => {
      const t = bezDiak(inp.value.trim());
      if (t.length < 2) { sug.hidden = true; return; }
      const hit = produkty.filter(p => t.split(/\s+/).every(w => bezDiak([p.kod, p.nazev, oemText(p.oem), (p.oem || []).map(o => String(o?.cislo ?? o).replace(/[^0-9a-z]/gi, '')).join(' '), strojeText(p.stroje), p.skladoveCislo].join(' ')).includes(w))).slice(0, 12);
      sug.hidden = false;
      sug.innerHTML = hit.length ? hit.map(p => `<button type="button" data-pick="${esc(p.id)}"><b>${esc(p.kod)}</b> ${esc(p.nazev)}<small>${esc(strojeText(p.stroje))}</small></button>`).join('') : '<p class="muted" style="margin:8px 12px">Nic jsme nenašli. Napište nám, díl dohledáme.</p>';
      sug.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => pridat([b.dataset.pick], `${P(b.dataset.pick)?.nazev || 'Díl'} přidán do seznamu.`));
    };
    q('[data-a=upravit]').onclick = () => {
      const el = q('[data-upr]');
      el.innerHTML = `<div class="card stack" style="background:var(--bg);margin-top:12px"><h3>Upravit seznam</h3>${formStroje(s)}
        <div class="row"><button class="btn" type="button" data-u="ok">Uložit</button><button class="btn ghost" type="button" data-u="x">Zrušit</button></div></div>`;
      napojStroj(el);
      el.querySelector('[data-u=x]').onclick = () => { el.innerHTML = ''; };
      el.querySelector('[data-u=ok]').onclick = () => { const z = ctiStroj(el); uloz({ ...z, nazev: z.nazev || nazevStroje(z) }, 'Uloženo.'); };
    };
    q('[data-a=smazat]').onclick = async () => {
      if (!confirm(`Smazat nákupní seznam „${s.nazev}“?`)) return;
      try { await deleteDoc(doc(db, 'shoppingLists', user.uid, 'seznamy', s.id)); seznamy = seznamy.filter(x => x.id !== s.id); otevreny = null; history.replaceState(null, '', '#ucet'); prehled(); }
      catch (err) { zprava('Nepodařilo se smazat: ' + (err?.message || err), 'err'); }
    };
    q('[data-a=tisk]')?.addEventListener('click', () => tiskSeznamu(s, sCenou, ceny.stav === 'schvalen'));
    q('[data-a=objednat]')?.addEventListener('click', async () => {
      const pol = sCenou.filter(x => x.p);
      const udaje = await formularObjednavky(q('[data-obj]'), { titulek: 'Objednat seznam „' + s.nazev + '“', souhrn: `${pol.length} ${pol.length === 1 ? 'položka' : pol.length < 5 ? 'položky' : 'položek'}${celkem ? ', orientačně ' + kcZ(celkem) + ' bez DPH' : ''}.` });
      if (!udaje) return;
      try {
        await objednatSeznam(user, s, pol.map(x => ({ productId: x.p.id, kod: x.p.kod || '', nazev: x.p.nazev || '', jednotka: jednotka(x.p), mnozstvi: Number(x.mnozstvi), cena: x.c ? x.c.c : null })), udaje);
        q('[data-obj]').innerHTML = '';
        zprava('Děkujeme, objednávku jsme přijali. Potvrdíme vám ji, najdete ji v části „Moje objednávky a faktury“. Seznam zůstává uložený pro příště.', 'ok');
        document.dispatchEvent(new CustomEvent('agri-objednavka'));
      } catch (err) { q('[data-obj]').innerHTML = ''; zprava('Objednávku se nepodařilo odeslat: ' + (err?.message || err), 'err'); }
    });
  }
}

function tiskSeznamu(s, pol, sCenou) {
  const w = open('', '_blank');
  if (!w) return alert('Prohlížeč zablokoval nové okno. Povolte prosím vyskakovací okna pro agrifim.cz.');
  const celkem = pol.reduce((t, x) => t + (x.c ? x.c.c * x.mnozstvi : 0), 0);
  w.document.write(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>Nákupní seznam ${esc(s.nazev)}</title>
<style>body{font:14px/1.5 Arial,sans-serif;color:#222;margin:32px}h1{font-size:22px;margin:0}.top{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #ec7a1c;padding-bottom:12px;margin-bottom:16px}
img{height:54px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{padding:7px 8px;border-bottom:1px solid #ddd;text-align:left}th{background:#f4f1ec}.r{text-align:right}.f{margin-top:24px;color:#666;font-size:12px}</style></head><body>
<div class="top"><img src="${location.origin}/img/agrifim-logo-doklad.png" alt="AGRIFIM"><div style="text-align:right"><h1>Nákupní seznam</h1><div><b>${esc(s.nazev)}</b>${s.znacka || s.typ ? '<br>stroj ' + esc(nazevStroje(s)) : ''}<br>${new Date().toLocaleDateString('cs-CZ')}</div></div></div>
<table><thead><tr><th>Kód</th><th>Díl</th><th class="r">Množství</th>${sCenou ? '<th class="r">Cena/j. bez DPH</th><th class="r">Celkem</th>' : ''}</tr></thead><tbody>
${pol.filter(x => x.p).map(x => `<tr><td>${esc(x.p.kod)}</td><td>${esc(x.p.nazev)}</td><td class="r">${esc(x.mnozstvi)} ${esc(jednotka(x.p))}</td>${sCenou ? `<td class="r">${x.c ? kcZ(x.c.c) : 'na dotaz'}</td><td class="r">${x.c ? kcZ(x.c.c * x.mnozstvi) : ''}</td>` : ''}</tr>`).join('')}
</tbody>${sCenou && celkem ? `<tfoot><tr><td colspan="4" class="r"><b>Celkem bez DPH</b></td><td class="r"><b>${kcZ(celkem)}</b></td></tr></tfoot>` : ''}</table>
<p class="f">AGRIFIM – díly na zpracování půdy · FIMAS s.r.o., Žďárská 424, 592 14 Nové Veselí · agrifim@fimas.cz · +420 566 667 470 · www.agrifim.cz</p>
<script>onload=()=>print()<\/script></body></html>`);
  w.document.close();
}

// ---------- „Do nákupního seznamu“ v detailu dílu (katalog na úvodní stránce) ----------
export function panelDoSeznamu(el, user, p) {
  if (!user?.emailVerified) {
    el.innerHTML = `<p class="muted" style="margin:12px 0 0;font-size:14px"><a href="ucet.html">Přihlaste se</a> a díly si ukládejte do nákupních seznamů pro své stroje.</p>`;
    return;
  }
  el.innerHTML = '<button class="btn soft" type="button" data-s="open" style="margin-top:12px;min-height:42px">+ Do nákupního seznamu</button><div data-s="panel"></div>';
  el.querySelector('[data-s=open]').onclick = async e => {
    e.target.disabled = true;
    const seznamy = await mojeSeznamy(user.uid);
    const panel = el.querySelector('[data-s=panel]');
    const stroj = (p.stroje || []).find(s => s && typeof s === 'object') || {};
    const vhodne = seznamy.filter(s => pasujeNaStroj(p, s.znacka, s.typ));
    const vychozi = (vhodne[0] || seznamy[0])?.id || '_novy';
    panel.innerHTML = `<div style="margin-top:10px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--card)">
      <div style="display:grid;grid-template-columns:minmax(0,1fr) 90px;gap:10px;align-items:end">
        <label style="display:block;font:600 14px Montserrat,sans-serif">Seznam<select data-s="sel" style="width:100%;min-height:42px;margin-top:4px;border-radius:10px;border:1px solid var(--line);padding:0 10px;font:15px Inter">
          ${seznamy.map(s => `<option value="${esc(s.id)}"${s.id === vychozi ? ' selected' : ''}>${esc(s.nazev)}${vhodne.includes(s) ? ' ✓ pasuje' : ''}</option>`).join('')}
          <option value="_novy"${vychozi === '_novy' ? ' selected' : ''}>+ Nový seznam${stroj.znacka ? ' pro ' + esc(nazevStroje(stroj)) : ''}</option></select></label>
        <label style="display:block;font:600 14px Montserrat,sans-serif">Kusů<input data-s="q" type="number" min="1" step="1" value="${Math.max(1, Number(p.minOdber) || 1)}" style="width:100%;min-height:42px;margin-top:4px;border-radius:10px;border:1px solid var(--line);padding:0 10px;font:15px Inter"></label>
      </div>
      <div class="row" style="display:flex;gap:10px;margin-top:10px;align-items:center;flex-wrap:wrap"><button class="btn" type="button" data-s="add" style="min-height:42px">Přidat</button><span data-s="msg" role="status" style="font-size:14px"></span></div></div>`;
    panel.querySelector('[data-s=add]').onclick = async b => {
      b.target.disabled = true;
      const msg = panel.querySelector('[data-s=msg]'), id = panel.querySelector('[data-s=sel]').value, q = Math.max(1, Number(panel.querySelector('[data-s=q]').value) || 1);
      try {
        let s = seznamy.find(x => x.id === id);
        if (!s) s = await novySeznam(user.uid, { znacka: stroj.znacka || '', typ: stroj.typ || '', polozky: [] });
        const n = await pridatPolozku(user.uid, s, p.id, q);
        msg.innerHTML = `Přidáno do „${esc(n.nazev)}“. <a href="ucet.html#seznam=${encodeURIComponent(n.id)}">Otevřít seznam</a>`;
        msg.style.color = 'var(--gr)';
        const i = seznamy.findIndex(x => x.id === n.id);
        if (i >= 0) seznamy[i] = n;
        else { seznamy.push(n); panel.querySelector('[data-s=sel]').insertAdjacentHTML('afterbegin', `<option value="${esc(n.id)}" selected>${esc(n.nazev)}</option>`); }
        b.target.disabled = false;
      } catch (err) { msg.textContent = 'Nepodařilo se přidat: ' + (err?.message || err); msg.style.color = '#b42318'; b.target.disabled = false; }
    };
  };
}
