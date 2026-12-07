// Texty e-mailových oznámení pro AGRIFIM (bez závislosti na Firebase, aby šly testovat samostatně)
const ADMIN_URL = 'https://agrifim.cz/admin.html';
const TYPY = { 'velky-podnik': 'Velký zemědělský podnik', 'mala-farma': 'Malá farma', 'obchodnik': 'Obchodník' };
const DOPRAVA = { osobni: 'Osobní odběr (Nové Veselí)', prepravce: 'Zaslat přepravcem' };
const EMAIL_RE = /^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$/;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// do předmětu nesmí projít konec řádku (vložení hlaviček)
const jedenRadek = v => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 150);
const kc = n => n == null || n === '' || !Number.isFinite(Number(n)) ? '' :
  Number(n).toLocaleString('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' Kč';
const datum = d => { if (!d) return ''; const x = new Date(String(d).length === 10 ? d + 'T12:00' : d); return isNaN(x) ? esc(d) : x.toLocaleDateString('cs-CZ', { timeZone: 'Europe/Prague' }); };
const replyTo = e => (e && EMAIL_RE.test(String(e).trim()) ? String(e).trim() : undefined);

const radky = pary => '<table style="border-collapse:collapse;font:14px Arial,sans-serif">' +
  pary.filter(([, v]) => v !== '' && v != null).map(([k, v]) =>
    `<tr><td style="padding:3px 14px 3px 0;color:#666;vertical-align:top">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join('') + '</table>';

const obal = (nadpis, telo) => `<!doctype html><html lang="cs"><body style="margin:0;padding:20px;background:#f4f2ee;font:15px/1.5 Arial,sans-serif;color:#222">
<div style="max-width:680px;margin:auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#4a4a4a;color:#fff;padding:14px 20px;font-weight:bold">AGRIFIM · <span style="color:#f08a24">${esc(nadpis)}</span></div>
<div style="padding:18px 20px">${telo}
<p style="margin:22px 0 0"><a href="${ADMIN_URL}" style="background:#f08a24;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;display:inline-block">Otevřít administraci</a></p>
</div><div style="padding:10px 20px;font-size:12px;color:#888;border-top:1px solid #eee">Automatické oznámení z agrifim.cz. Odpovědí na tento e-mail napíšete přímo zákazníkovi.</div></div></body></html>`;

const zakaznikPary = z => [
  ['Firma', z.firma], ['IČO', z.ico], ['DIČ', z.dic],
  ['Adresa', [z.ulice, [z.psc, z.mesto].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
  ['Kontakt', z.jmeno], ['Telefon', z.telefon], ['E-mail', z.email]
];

function registrace(u) {
  const typ = TYPY[u.typZakaznika] || u.typZakaznika || '';
  const html = obal('Nová registrace', `<p>Na agrifim.cz se zaregistroval nový zákazník. Čeká na schválení a přidělení cenové kategorie.</p>` +
    radky([['Typ zákazníka', typ], ...zakaznikPary(u),
      ['Výměra', u.vymeraHa ? u.vymeraHa + ' ha' : ''], ['Stroje', u.stroje]]));
  const text = `Nová registrace na agrifim.cz\n${typ}\n${u.firma || ''} (IČO ${u.ico || ''})\n${u.jmeno || ''}, ${u.telefon || ''}, ${u.email || ''}\n\nSchválení: ${ADMIN_URL}`;
  return { subject: jedenRadek(`Nová registrace: ${u.firma || u.email || 'zákazník'}${typ ? ' (' + typ + ')' : ''}`), html, text, replyTo: replyTo(u.email) };
}

function objednavka(o, id) {
  const z = o.zakaznik || {};
  const pol = Array.isArray(o.polozky) ? o.polozky : [];
  let celkem = 0, maCeny = true;
  const tr = pol.map(p => {
    const c = Number(p.cena), m = Number(p.mnozstvi) || 0;
    if (Number.isFinite(c) && p.cena != null) celkem += c * m; else maCeny = false;
    return `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(p.kod)}</td><td style="padding:4px 8px;border-bottom:1px solid #eee">${esc(p.nazev)}</td>` +
      `<td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${esc(m)} ${esc(p.jednotka || 'ks')}</td>` +
      `<td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${esc(kc(p.cena))}</td></tr>`;
  }).join('');
  const zdroj = o.zdroj === 'nabidka' ? `z nabídky ${o.offerCislo || ''}`.trim() : `z nákupního seznamu${o.seznamNazev ? ' „' + o.seznamNazev + '“' : ''}${o.stroj ? ' (' + o.stroj + ')' : ''}`;
  const tab = `<table style="border-collapse:collapse;width:100%;font:14px Arial,sans-serif;margin:12px 0">
<tr style="background:#f4f2ee"><th style="padding:6px 8px;text-align:left">Kód</th><th style="padding:6px 8px;text-align:left">Díl</th><th style="padding:6px 8px;text-align:right">Množství</th><th style="padding:6px 8px;text-align:right">Cena/ks</th></tr>${tr}
${maCeny && pol.length ? `<tr><td colspan="3" style="padding:6px 8px;text-align:right"><b>Celkem bez DPH</b></td><td style="padding:6px 8px;text-align:right"><b>${esc(kc(celkem))}</b></td></tr>` : ''}</table>`;
  const html = obal('Objednávka z e-shopu', `<p>Zákazník odeslal objednávku ${esc(zdroj)}. V administraci ji převezmete v záložce Objednávky → Z e-shopu.</p>` +
    radky(zakaznikPary(z)) + tab +
    radky([['Doprava', DOPRAVA[o.doprava] || o.doprava], ['Požadovaný termín', datum(o.termin)],
      ['Číslo objednávky zákazníka', o.cisloObjZakaznika], ['Poznámka', o.poznamka]]) +
    (maCeny ? '' : '<p style="color:#666;font-size:13px">U položek bez ceny dopočítejte cenu podle smlouvy zákazníka.</p>'));
  const text = `Objednávka z e-shopu agrifim.cz (${zdroj})\n${z.firma || ''}, ${z.jmeno || ''}, ${z.telefon || ''}, ${z.email || ''}\n` +
    pol.map(p => `- ${p.kod || ''} ${p.nazev || ''}: ${p.mnozstvi || 0} ${p.jednotka || 'ks'}${p.cena != null ? ' à ' + kc(p.cena) : ''}`).join('\n') +
    (maCeny && pol.length ? `\nCelkem bez DPH: ${kc(celkem)}` : '') + `\n\n${ADMIN_URL}`;
  return { subject: jedenRadek(`Objednávka z e-shopu: ${z.firma || z.email || id}${maCeny && pol.length ? ', ' + kc(celkem) : ''}`), html, text, replyTo: replyTo(z.email) };
}

function zrusena(o, id) {
  const z = o.zakaznik || {};
  return {
    subject: jedenRadek(`Zákazník zrušil objednávku z e-shopu: ${z.firma || z.email || id}`),
    html: obal('Zrušená objednávka', `<p>Zákazník zrušil objednávku odeslanou z e-shopu${o.offerCislo ? ' (nabídka ' + esc(o.offerCislo) + ')' : ''}.</p>` + radky(zakaznikPary(z))),
    text: `Zákazník ${z.firma || z.email || ''} zrušil objednávku z e-shopu.\n${ADMIN_URL}`,
    replyTo: replyTo(z.email)
  };
}

function nabidka(n, status) {
  const z = n.zakaznik || {};
  const co = status === 'prijata' ? 'přijal' : 'odmítl';
  return {
    subject: jedenRadek(`Zákazník ${co} nabídku ${n.cislo || ''}: ${z.firma || z.email || ''}`),
    html: obal(status === 'prijata' ? 'Nabídka přijata' : 'Nabídka odmítnuta',
      `<p>Zákazník ${co} cenovou nabídku <b>${esc(n.cislo)}</b>${n.celkem != null ? ' v hodnotě ' + esc(kc(n.celkem)) + ' bez DPH' : ''}.</p>` +
      (status === 'prijata' ? '<p>Pokud ji rovnou objednal, přijde zvlášť i oznámení o objednávce. Fixní ceny nastavíte v Nabídkách tlačítkem Zafixovat ceny.</p>' : '') +
      radky(zakaznikPary(z))),
    text: `Zákazník ${z.firma || z.email || ''} ${co} nabídku ${n.cislo || ''}.\n${ADMIN_URL}`,
    replyTo: replyTo(z.email)
  };
}

module.exports = { registrace, objednavka, zrusena, nabidka, esc, jedenRadek };
