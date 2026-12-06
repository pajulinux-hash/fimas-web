// Společné pro doklady agrifim.cz: údaje firmy, číselné řady, QR platba a tisk faktury (admin i zákaznický účet)
import { db, esc, doc, getDoc, runTransaction } from './fb.js';

export const KONTAKT_EMAIL = 'agrifim@fimas.cz';
export const FIRMA = {
  nazev: 'FIMAS s.r.o.', ulice: 'Žďárská 424', psc: '592 14', mesto: 'Nové Veselí',
  ico: '26231646', dic: 'CZ26231646', telefon: '+420 566 667 470', email: KONTAKT_EMAIL, web: 'www.agrifim.cz',
  rejstrik: 'Firma je registrována u KS v Brně, oddíl C, vložka 38771 ze dne 7.12.2000'
};
// Výchozí nastavení fakturace (mění se v adminu: Faktury → Nastavení, uloženo v adminSettings/fakturace)
export const FAKTURACE_VYCHOZI = {
  rada: String(new Date().getFullYear()) + '-8', delkaCisla: 5, dalsi: 1, splatnost: 10, sazba: 21,
  vystavil: 'Juráček Pavel', ucet: '154933540/0600', banka: 'MONETA Money Bank, a.s.', swift: 'AGBACZPP',
  formaUhrady: 'platebním příkazem',
  text: 'Kupující souhlasí s datem splatnosti uvedeným na faktuře. Dodané zboží je až do úplného zaplacení majetkem dodavatele.\n' +
    'V případě pozdního zaplacení Vám budeme nuceni vyměřit úrok – smluvní pokutu z dlužné částky 0,05 % za každý den prodlení.\n' +
    'FIMAS s.r.o. zpracovává osobní údaje fyzických osob v souladu s Nařízením Evropského parlamentu a Rady (EU) 2016/679 – GDPR, podrobnosti na www.agrifim.cz/ochrana-osobnich-udaju.html'
};
export const FORMY_UHRADY = ['platebním příkazem', 'hotově', 'kartou', 'dobírkou'];

export const dnes = () => new Date().toISOString().slice(0, 10);
export const zaDni = (n, od) => { const d = od ? new Date(od + 'T12:00:00') : new Date(); d.setDate(d.getDate() + Number(n || 0)); return d.toISOString().slice(0, 10); };
export const czDatum = iso => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('cs-CZ') : '';
export const r2 = n => Math.round((Number(n) || 0) * 100 + Number.EPSILON * 100) / 100;
export const cislo = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
export const kc2 = n => (Number(n) || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const mn = n => (Number(n) || 0).toLocaleString('cs-CZ', { maximumFractionDigits: 3 });
export const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export async function nastaveniFakturace() {
  try { return { ...FAKTURACE_VYCHOZI, ...((await getDoc(doc(db, 'adminSettings', 'fakturace'))).data() || {}) }; }
  catch { return { ...FAKTURACE_VYCHOZI }; }
}

// Další číslo dokladu v řadě (objednávky O2026-0001, příjemky PR2026-0001) – uvnitř transakce, aby se čísla neopakovala
export async function dalsiCisloTx(tx, rada, delka = 4) {
  const ref = doc(db, 'adminSettings', 'citace');
  const d = (await tx.get(ref)).data() || {};
  const n = (Number(d[rada]) || 0) + 1;
  tx.set(ref, { [rada]: n }, { merge: true });
  return rada + String(n).padStart(delka, '0');
}
export async function dalsiCislo(rada, delka = 4) {
  return runTransaction(db, tx => dalsiCisloTx(tx, rada, delka));
}

// Výpočet faktury: DPH po řádcích a rekapitulace „vypočteno ze základu“ (jako ve WinFAS)
export function spocitej(polozky, formaUhrady) {
  const rek = {};
  const radky = polozky.map(p => {
    const bez = r2((Number(p.mnozstvi) || 0) * (Number(p.cena) || 0));
    const sazba = Number(p.sazba ?? 21);
    const dph = r2(bez * sazba / 100);
    (rek[sazba] ||= { zaklad: 0 }).zaklad = r2(rek[sazba].zaklad + bez);
    return { ...p, bez, dph, s: r2(bez + dph) };
  });
  for (const k of Object.keys(rek)) { rek[k].dph = r2(rek[k].zaklad * Number(k) / 100); rek[k].celkem = r2(rek[k].zaklad + rek[k].dph); }
  const zaklad = r2(Object.values(rek).reduce((s, x) => s + x.zaklad, 0));
  const dph = r2(Object.values(rek).reduce((s, x) => s + x.dph, 0));
  const celkem = r2(zaklad + dph);
  const kUhradeBez = formaUhrady === 'hotově' ? Math.round(celkem) : celkem;
  return { radky, rek, zaklad, dph, celkem, zaokrouhleni: r2(kUhradeBez - celkem), kUhrade: kUhradeBez };
}

// IBAN z českého čísla účtu „předčíslí-číslo/banka“
export function iban(ucet) {
  const m = String(ucet || '').replace(/\s/g, '').match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
  if (!m) return '';
  const bban = m[3] + (m[1] || '').padStart(6, '0') + m[2].padStart(10, '0');
  const zb = BigInt(bban + '123500') % 97n;
  return 'CZ' + String(98n - zb).padStart(2, '0') + bban;
}
const ascii = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[*]/g, ' ').toUpperCase();
export function spd(f) {
  const ib = f.dodavatel?.iban || iban(f.dodavatel?.ucet);
  if (!ib || !(f.kUhrade > 0)) return '';
  return ['SPD*1.0', 'ACC:' + ib + (f.dodavatel?.swift ? '+' + f.dodavatel.swift : ''), 'AM:' + Number(f.kUhrade - (f.zaplaceno || 0)).toFixed(2), 'CC:CZK',
    'X-VS:' + f.vs, 'DT:' + String(f.splatnost || '').replace(/-/g, ''), 'MSG:' + ascii('FAKTURA ' + f.cislo).slice(0, 60)].join('*');
}
let qrLib;
export function nactiQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return qrLib ||= new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
    s.onload = () => ok(window.qrcode); s.onerror = () => { qrLib = null; ko(new Error('QR knihovnu se nepodařilo načíst')); };
    document.head.appendChild(s);
  });
}
export async function qrSvg(text) {
  if (!text) return '';
  try { const q = (await nactiQr())(0, 'M'); q.addData(text); q.make(); return q.createSvgTag(3, 0); } catch { return ''; }
}

const adr = o => [o.ulice, [o.psc, o.mesto].filter(Boolean).join(' ')].filter(Boolean);

// ---------- Tisk faktury (rozložení podle vzoru FIMAS / WinFAS) ----------
export async function tiskFaktury(f) {
  const w = open('', '_blank');
  if (!w) return alert('Prohlížeč zablokoval nové okno. Povolte prosím vyskakovací okna pro agrifim.cz.');
  w.document.write('<p style="font:16px sans-serif;padding:20px">Připravuji fakturu…</p>');
  const d = f.dodavatel || {}, o = f.odberatel || {};
  const v = spocitej(f.polozky || [], f.formaUhrady);
  const qr = f.status === 'storno' ? '' : await qrSvg(spd({ ...f, kUhrade: v.kUhrade }));
  const zbyva = r2(v.kUhrade - (Number(f.zaplaceno) || 0));
  const html = `<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><title>Faktura ${esc(f.cislo)}</title>
<style>
@page{size:A4;margin:10mm 11mm}*{box-sizing:border-box}body{font:10.5px/1.35 Arial,Helvetica,sans-serif;color:#111;margin:0}
.hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1.5px solid #111;padding-bottom:3px}
.hd h1{font:700 15px Arial;margin:0;flex:1;text-align:center}.hd .c{font:700 15px Arial}
.logo{display:flex;align-items:center;justify-content:space-between;margin:8px 0 6px}.logo img{height:54px}.logo .str{color:#555}
.box{border:1px solid #111;border-radius:3px;padding:6px 8px;position:relative}.lbl{position:absolute;top:-7px;left:6px;background:#fff;padding:0 3px;font-size:9px}
.g2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}.b{font-weight:700;font-size:12px}
.grey{background:#e6e6e6}.kv{display:grid;grid-template-columns:118px 10px 1fr;row-gap:1px}.kv b{font-weight:700}
.qr{position:absolute;right:8px;top:6px;text-align:center;font-size:9px;color:#888}.qr svg{width:84px;height:84px;display:block;background:#fff;padding:3px}
table{width:100%;border-collapse:collapse}.it th{font-weight:700;text-align:left;border-top:1px solid #111;border-bottom:1px solid #111;padding:3px 4px;vertical-align:bottom}
.it td{padding:2px 4px;vertical-align:top}.it th.r{text-align:right}.r{text-align:right;white-space:nowrap}.it .sub td{border-bottom:1px solid #bbb;padding-top:0;color:#222}
.dav td{font-weight:700;padding-top:6px;border-bottom:1px solid #111}
.sum{display:grid;grid-template-columns:1.1fr 1fr;gap:16px;margin-top:12px;align-items:start}.rek td{padding:2px 6px}.rek th{font-weight:400;padding:2px 6px}
.tot td{padding:3px 6px;font-size:12px}.tot .ku td{font-weight:700;font-size:13px;background:#e6e6e6}
.txt{margin-top:16px;white-space:pre-line}.sig{display:flex;gap:60px;margin-top:34px}.ft{margin-top:22px}
.storno{position:fixed;top:40%;left:0;right:0;text-align:center;font:900 90px Arial;color:rgba(200,0,0,.18);transform:rotate(-20deg)}
@media screen{body{max-width:820px;margin:20px auto;padding:0 14px}.print{position:fixed;bottom:16px;right:16px;font:700 14px Arial;background:#ec7a1c;border:0;border-radius:6px;padding:10px 16px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.2)}}
@media print{.print{display:none}}
</style></head><body>
<button class="print" onclick="print()">Tisk / uložit jako PDF</button>
${f.status === 'storno' ? '<div class="storno">STORNO</div>' : ''}
<div class="hd"><span style="width:120px"></span><h1>Faktura - daňový doklad</h1><span class="c">${esc(f.cislo)}</span></div>
<div class="logo"><img src="${location.origin}/img/agrifim-logo-doklad.png" alt="AGRIFIM"><span class="str">Strana 1/1</span></div>
<div class="g2">
  <div class="box"><span class="lbl">DODAVATEL:</span><div class="b">${esc(d.nazev)}</div><div class="b" style="font-size:11px">${adr(d).map(esc).join('<br>')}</div>
    <div class="b" style="font-size:11px">IČ: ${esc(d.ico)}&nbsp; DIČ: ${esc(d.dic)}</div><div style="font-size:8.5px;margin-top:14px">${esc(d.rejstrik || '')}</div></div>
  <div class="box grey"><span class="lbl" style="background:#e6e6e6">ODBĚRATEL:</span><span style="position:absolute;right:8px;top:4px;font-weight:700">${f.cisloOdberatele ? '( ' + esc(f.cisloOdberatele) + ' )' : ''}</span>
    <div class="b" style="margin-top:6px">${esc(o.firma)}</div><div class="b" style="font-size:11px">${adr(o).map(esc).join('<br>')}</div>
    <div class="b" style="font-size:11px">${o.ico ? 'IČ: ' + esc(o.ico) : ''}${o.dic ? '&nbsp; DIČ: ' + esc(o.dic) : ''}</div></div>
</div>
<div class="g2">
  <div class="box"><div class="kv">
    <span>Datum usk. zd. plnění</span><span>:</span><span>${esc(czDatum(f.duzp))}</span>
    <span>Datum vystavení</span><span>:</span><span>${esc(czDatum(f.datumVystaveni))}</span>
    <span>Datum splatnosti</span><span>:</span><b>${esc(czDatum(f.splatnost))}</b>
    <span>Fakturu vystavil</span><span>:</span><span>${esc(f.vystavil || '')}</span>
    <span>&nbsp;</span><span></span><span></span>
    <span></span><span>:</span><span>${esc(f.kontaktEmail || KONTAKT_EMAIL)}</span></div></div>
  <div class="box grey" style="min-height:96px"><div class="kv" style="grid-template-columns:86px 10px 1fr;padding-right:92px">
    <span>Forma úhrady</span><span>:</span><b>${esc(f.formaUhrady || '')}</b>
    <span>Var.symbol</span><span>:</span><b>${esc(f.vs)}</b>
    ${f.formaUhrady === 'platebním příkazem' || !f.formaUhrady ? `<span>Číslo účtu</span><span>:</span><b>${esc(d.ucet)}</b>
    <span>Banka</span><span>:</span><span>${esc(d.banka)}</span><span>SWIFT</span><span>:</span><b>${esc(d.swift)}</b>
    ${d.iban ? `<span>IBAN</span><span>:</span><span>${esc(d.iban.replace(/(.{4})/g, '$1 ').trim())}</span>` : ''}` : ''}</div>
    ${qr ? `<div class="qr">QR platba${qr}</div>` : ''}</div>
</div>
<div style="margin:6px 0 2px">${f.objednal ? 'Objednal ' + esc(f.objednal) : ''}</div>
<table class="it"><thead><tr><th style="width:110px">Číslo</th><th>Název</th><th class="r">Množství</th><th class="r">Cena/MJ<br>bez DPH</th><th class="r">Cena celkem<br>bez DPH</th><th class="r">Sazba<br>DPH</th><th class="r">DPH</th><th class="r">Cena celkem<br>s DPH</th></tr></thead><tbody>
${f.orderCislo || f.davka ? `<tr class="dav"><td colspan="8">Dodávka: ${esc(f.cislo)} - dávka ${esc(f.davka || 1)} - ${esc(czDatum(f.duzp))}${f.orderCislo ? ' - Objednávka: ' + esc(f.orderCislo) : ''}</td></tr>` : ''}
${v.radky.map(p => `<tr><td>${esc(p.cislo || p.kod || '')}</td><td>${esc(String(p.nazev || '').slice(0, 44))}${String(p.nazev || '').length > 44 ? ' &gt;' : ''}</td><td class="r">${mn(p.mnozstvi).replace(/^(\d+)$/, '$1,000')} ${esc(p.jednotka || 'ks')}</td>
  <td class="r">${kc2(p.cena)}</td><td class="r">${kc2(p.bez)}</td><td class="r">${esc(p.sazba ?? 21)}</td><td class="r">${kc2(p.dph)}</td><td class="r">${kc2(p.s)}</td></tr>
  <tr class="sub"><td colspan="8">${esc(p.nazev)}${p.kod && p.cislo && p.kod !== p.cislo ? ', kód ' + esc(p.kod) : ''}${Number(p.sleva) ? `, Sleva na MJ -${kc2(r2((p.cenaKatalog || 0) - p.cena))} z ${kc2(p.cenaKatalog)} CZK,  (-${kc2(p.sleva)}%)` : ''}${p.poznamka ? ', ' + esc(p.poznamka) : ''}</td></tr>`).join('')}
</tbody></table>
<div class="sum">
  <div class="box" style="padding:4px 6px"><div style="text-align:center;font-weight:700;font-size:11.5px">Rekapitulace DPH v CZK</div><div style="text-align:center;font-size:8.5px">vypočteno ze základu</div>
    <table class="rek"><tr><th style="text-align:left">Sazba[%]</th><th class="r grey">Základ daně</th><th class="r">Daň</th><th class="r">Celkem</th></tr>
    ${Object.entries(v.rek).map(([s, x]) => `<tr><td class="r" style="text-align:left">${kc2(s).replace(',00', ',0')}</td><td class="r">${kc2(x.zaklad)}</td><td class="r">${kc2(x.dph)}</td><td class="r">${kc2(x.celkem)}</td></tr>`).join('')}
    <tr><td><b style="font-size:12px">Celkem:</b></td><td class="r">${kc2(v.zaklad)}</td><td class="r"><b>${kc2(v.dph)}</b></td><td class="r">${kc2(v.celkem)}</td></tr>
    <tr><td colspan="3">Zaokrouhlení úhrady:</td><td class="r">${kc2(v.zaokrouhleni)}</td></tr></table></div>
  <table class="tot"><tr><td><b>Celkem</b></td><td class="r"><b>${kc2(v.kUhrade)} CZK</b></td></tr><tr><td>Zaplaceno</td><td class="r">${kc2(f.zaplaceno || 0)} CZK</td></tr>
    <tr class="ku"><td>K úhradě</td><td class="r">${kc2(f.status === 'storno' ? 0 : zbyva)} CZK</td></tr></table>
</div>
${f.poznamka ? `<div class="txt">${esc(f.poznamka)}</div>` : ''}
<div class="txt">${esc(f.text || '')}</div>
<div class="sig"><span>Předal:................................................</span><span>Převzal:...............................................</span></div>
<div class="ft">E-mail: ${esc(f.kontaktEmail || KONTAKT_EMAIL)} &nbsp;&nbsp; ${esc(d.web || 'www.agrifim.cz')} &nbsp;&nbsp; tel. ${esc(d.telefon || FIRMA.telefon)}</div>
</body></html>`;
  w.document.open(); w.document.write(html); w.document.close();
}
