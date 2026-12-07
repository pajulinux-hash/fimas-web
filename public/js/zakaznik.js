// Společné funkce zákaznické části agrifim.cz: katalog, ceny zákazníka, upozornění na nové nabídky,
// odeslání objednávky z e-shopu (orderRequests) z nabídky nebo z nákupního seznamu.
import {
  db, esc, doc, getDoc, setDoc, collection, getDocs, query, where, serverTimestamp, writeBatch
} from './fb.js';

export const dnes = () => new Date().toISOString().slice(0, 10);
export const bezDiak = t => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const kcZ = n => (Number(n) || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';
export const strojeText = s => (s || []).map(x => typeof x === 'string' ? x : [x.znacka, x.typ].filter(Boolean).join(' ')).join(', ');
export const oemText = o => (o || []).map(x => typeof x === 'string' ? x : [x.vyrobce, x.cislo].filter(Boolean).join(' ')).join(', ');

// ---------- katalog (veřejné produkty bez cen) ----------
let katalog = null;
export function nactiProdukty() {
  katalog ||= getDocs(query(collection(db, 'products'), where('aktivni', '==', true)))
    .then(s => s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.nazev).localeCompare(String(b.nazev), 'cs')))
    .catch(() => []);
  return katalog;
}

// Pasuje díl na stroj? Značka musí sedět, typ (je-li zadaný) se hledá v typech stroje dílu bez ohledu na diakritiku.
export function pasujeNaStroj(p, znacka, typ) {
  const z = bezDiak(znacka), t = bezDiak(typ).replace(/\s+/g, ' ').trim();
  if (!z) return false;
  return (p.stroje || []).some(s => {
    const sz = bezDiak(typeof s === 'string' ? s : s.znacka), st = bezDiak(typeof s === 'string' ? s : s.typ);
    if (!sz.includes(z)) return false;
    if (!t || !st) return true;
    return t.split(' ').filter(w => w.length > 1).some(w => st.includes(w));
  });
}

// ---------- ceny zákazníka: platná fixní cena > ceník jeho kategorie ----------
export async function nactiCeny(u) {
  const out = { stav: u ? 'ceka' : 'host', cenik: {}, vlastni: {} };
  if (u?.emailVerified) {
    try {
      const a = (await getDoc(doc(db, 'approvals', u.uid))).data();
      if (a?.approved && a.priceGroup) {
        const [c, v] = await Promise.all([getDoc(doc(db, 'priceLists', a.priceGroup)), getDocs(collection(db, 'customerPrices', u.uid, 'items'))]);
        out.cenik = c.data()?.prices || {};
        out.vlastni = Object.fromEntries(v.docs.map(d => [d.id, d.data()]));
        out.stav = 'schvalen';
      }
    } catch {}
  }
  out.cena = p => {
    if (!p || out.stav !== 'schvalen') return null;
    const v = out.vlastni[p.id];
    if (v?.price != null && (!v.validTo || v.validTo >= dnes()) && (!v.validFrom || v.validFrom <= dnes())) return { c: v.price, fix: true };
    if (p.zobrazitCenu === false) return null;
    return out.cenik[p.id] != null ? { c: out.cenik[p.id] } : null;
  };
  return out;
}

// ---------- nabídky a upozornění ----------
// Odeslané a platné nabídky zákazníka; „nová“ = zákazník ji ještě neotevřel (chybí zobrazenoAt)
export async function nabidkyKVyrizeni(u) {
  if (!u?.emailVerified) return [];
  try {
    const s = await getDocs(query(collection(db, 'offers'), where('customerUid', '==', u.uid), where('status', 'in', ['odeslana'])));
    return s.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => !o.platnostDo || o.platnostDo >= dnes())
      .map(o => ({ ...o, nova: !o.zobrazenoAt })).sort((a, b) => String(b.cislo).localeCompare(String(a.cislo), 'cs', { numeric: true }));
  } catch { return []; }
}
export const oznacitZobrazeno = id => setDoc(doc(db, 'offers', id), { zobrazenoAt: serverTimestamp() }, { merge: true }).catch(() => {});

// Ikona aplikace (PWA na mobilu) ukáže počet nových nabídek, pokud to systém umí
export function odznakAplikace(n) {
  try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch {}
}

// Upozornění na webu: lišta dole na obrazovce, zavřená se v této relaci už neukáže (dokud nepřijde další nabídka)
export function liskaUpozorneni(nabidky) {
  document.getElementById('agriNotif')?.remove();
  const nove = nabidky.filter(o => o.nova);
  const klic = 'agrifim-notif-' + nove.map(o => o.id).join(',');
  if (!nove.length || sessionStorage.getItem(klic)) return;
  if (!document.getElementById('agriNotifCss')) {
    const css = document.createElement('style'); css.id = 'agriNotifCss';
    css.textContent = `#agriNotif{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:60;width:min(640px,calc(100vw - 24px));
display:flex;gap:14px;align-items:center;background:#2b2f35;color:#fff;border-radius:16px;padding:14px 16px;box-shadow:0 14px 40px rgba(0,0,0,.35);border:1px solid rgba(236,122,28,.6);
font:15px/1.45 Inter,system-ui,sans-serif;animation:agriIn .35s ease-out}
#agriNotif .ic{flex:none;width:40px;height:40px;border-radius:12px;background:#ec7a1c;color:#1d1a17;display:grid;place-items:center}
#agriNotif b{font-family:Montserrat,sans-serif}#agriNotif p{margin:0;flex:1}
#agriNotif a.go{flex:none;background:#ec7a1c;color:#1d1a17;font:600 14px Montserrat,sans-serif;text-decoration:none;border-radius:10px;padding:10px 14px;white-space:nowrap}
#agriNotif button{flex:none;background:none;border:0;color:#cfd2d6;font-size:20px;cursor:pointer;width:36px;height:36px;border-radius:8px}
#agriNotif button:hover{background:rgba(255,255,255,.08)}
@media(max-width:560px){#agriNotif{flex-wrap:wrap}#agriNotif p{flex:1 1 calc(100% - 100px)}#agriNotif a.go{flex:1;text-align:center}}
@keyframes agriIn{from{opacity:0;transform:translate(-50%,16px)}}@media(prefers-reduced-motion:reduce){#agriNotif{animation:none}}`;
    document.head.append(css);
  }
  const t = nove.length === 1
    ? `Máte novou cenovou nabídku <b>${esc(nove[0].cislo)}</b>${nove[0].platnostDo ? ', platí do ' + esc(new Date(nove[0].platnostDo + 'T12:00').toLocaleDateString('cs-CZ')) : ''}.`
    : `Máte <b>${nove.length} nové cenové nabídky</b>.`;
  const el = document.createElement('div');
  el.id = 'agriNotif'; el.setAttribute('role', 'status');
  el.innerHTML = `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M6 9a6 6 0 1 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9Z M10 19a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg></span>
    <p>${t} Můžete ji přijmout a rovnou objednat.</p><a class="go" href="ucet.html#nabidky">Zobrazit nabídku</a><button type="button" aria-label="Zavřít upozornění">✕</button>`;
  el.querySelector('button').onclick = () => { sessionStorage.setItem(klic, '1'); el.remove(); };
  document.body.append(el);
}

// ---------- objednávka z e-shopu ----------
const profilZak = async uid => {
  try {
    const p = (await getDoc(doc(db, 'users', uid))).data() || {};
    return Object.fromEntries(['firma', 'ico', 'dic', 'ulice', 'mesto', 'psc', 'jmeno', 'email', 'telefon'].map(k => [k, p[k] || '']));
  } catch { return {}; }
};

// Z nabídky: položky přesně podle nabídky; je-li nabídka ještě „odeslaná“, zároveň ji přijme (jedna dávka zápisů)
export async function objednatNabidku(u, o, { doprava, termin, cisloObjZakaznika, poznamka }) {
  const b = writeBatch(db);
  if (o.status === 'odeslana') b.update(doc(db, 'offers', o.id), { status: 'prijata', respondedAt: serverTimestamp() });
  b.set(doc(db, 'orderRequests', 'N-' + o.id), {
    uid: u.uid, zdroj: 'nabidka', offerId: o.id, offerCislo: o.cislo || '', polozky: o.polozky,
    doprava, termin: termin || null, cisloObjZakaznika: cisloObjZakaznika || '', poznamka: poznamka || '',
    zakaznik: { ...(await profilZak(u.uid)), email: u.email }, status: 'nova', createdAt: serverTimestamp()
  });
  await b.commit();
}

// Z nákupního seznamu: položky s množstvím, ceny dopočítá AGRIFIM podle smlouvy (cena je jen orientační)
export async function objednatSeznam(u, seznam, polozky, { doprava, termin, cisloObjZakaznika, poznamka }) {
  const ref = doc(collection(db, 'orderRequests'));
  await setDoc(ref, {
    uid: u.uid, zdroj: 'seznam', seznamId: seznam.id, seznamNazev: seznam.nazev || '', stroj: [seznam.znacka, seznam.typ].filter(Boolean).join(' '),
    polozky, doprava, termin: termin || null, cisloObjZakaznika: cisloObjZakaznika || '', poznamka: poznamka || '',
    zakaznik: { ...(await profilZak(u.uid)), email: u.email }, status: 'nova', createdAt: serverTimestamp()
  });
  return ref.id;
}

// Formulář objednávky (doprava, termín, číslo objednávky zákazníka, poznámka) do daného prvku; vrací Promise s údaji nebo null
export function formularObjednavky(el, { titulek, souhrn }) {
  return new Promise(res => {
    el.innerHTML = `<div class="card stack" style="background:var(--bg);margin-top:12px">
      <h3>${esc(titulek)}</h3>${souhrn ? `<p class="muted" style="margin:0">${souhrn}</p>` : ''}
      <fieldset><legend>Doprava</legend><div class="choices" style="grid-template-columns:repeat(2,minmax(0,1fr))">
        <label class="choice"><input type="radio" name="dop" value="osobni" checked>Osobní odběr zdarma<small>sklad FIMAS, Žďárská 424, Nové Veselí, Po–Pá 7–15</small></label>
        <label class="choice"><input type="radio" name="dop" value="prepravce">Zaslat přepravcem<small>za cenu dopravy</small></label>
      </div></fieldset>
      <div class="grid2"><div><label>Požadovaný termín <small>(nepovinné)</small><input type="date" data-k="termin" min="${dnes()}"></label></div>
        <div><label>Vaše číslo objednávky <small>(nepovinné)</small><input data-k="cislo" maxlength="40"></label></div>
        <div class="full"><label>Poznámka <small>(nepovinné)</small><textarea data-k="pozn" maxlength="1000" placeholder="např. kdo si díly vyzvedne"></textarea></label></div></div>
      <p class="muted" style="margin:0;font-size:14px">Objednávku potvrdíme e-mailem nebo telefonicky. Ceny jsou bez DPH podle vašeho zákaznického účtu.</p>
      <div class="row"><button class="btn" type="button" data-a="ok">Odeslat objednávku</button><button class="btn ghost" type="button" data-a="zpet">Zpět</button></div></div>`;
    el.querySelector('[data-a=zpet]').onclick = () => { el.innerHTML = ''; res(null); };
    el.querySelector('[data-a=ok]').onclick = e => {
      e.target.disabled = true;
      res({
        doprava: el.querySelector('input[name=dop]:checked')?.value || 'osobni', termin: el.querySelector('[data-k=termin]').value || null,
        cisloObjZakaznika: el.querySelector('[data-k=cislo]').value.trim(), poznamka: el.querySelector('[data-k=pozn]').value.trim()
      });
    };
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}
