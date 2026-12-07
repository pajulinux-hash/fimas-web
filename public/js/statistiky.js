// Statistika návštěv agrifim.cz (jen admin), podle vzoru adrparts.cz
// Čte visits/{RRRR-MM-DD} (počítadlo v pocitadlo.js) a pro konverzi objednávky z e-shopu (orderRequests) a objednávky (orders).
import { db, esc, chyba, kc, collection, getDocs, pragueDay, NOSTATS } from './fb.js';

const MESICE = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];
const cis = n => (Number(n) || 0).toLocaleString('cs-CZ');
const pct = (a, b) => b ? (100 * a / b).toLocaleString('cs-CZ', { maximumFractionDigits: 2 }) + ' %' : '–';
const czDen = iso => { const [r, m, d] = iso.split('-'); return `${+d}. ${+m}. ${r}`; };
const denZ = t => t?.toDate ? pragueDay(t.toDate()) : '';
const sum = (arr, k) => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);

let root, nav = [], esh = [], obj = [], rok = +pragueDay().slice(0, 4);

export async function initStatistiky(el) {
  root = el;
  root.innerHTML = '<p class="muted">Načítám statistiku…</p>';
  const chyby = [];
  const [v, r, o] = await Promise.all(['visits', 'orderRequests', 'orders'].map(n =>
    getDocs(collection(db, n)).then(s => s.docs).catch(e => { chyby.push(chyba(e)); return []; })));
  nav = v.map(d => ({ den: d.id, ...d.data() })).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.den));
  esh = r.map(d => d.data()).filter(x => x.status !== 'zrusena').map(x => ({ den: denZ(x.createdAt) })).filter(x => x.den);
  obj = o.map(d => d.data()).filter(x => x.status !== 'storno').map(x => ({ den: denZ(x.createdAt), bez: Number(x.totalBezDph ?? x.total) || 0 })).filter(x => x.den);
  vykresli(chyby);
}
export const obnov = () => root && initStatistiky(root);

function vykresli(chyby) {
  const dnes = pragueDay(), tedM = dnes.slice(0, 7);
  const roky = [...new Set([+dnes.slice(0, 4), ...nav.map(x => +x.den.slice(0, 4)), ...esh.map(x => +x.den.slice(0, 4))])].sort((a, b) => b - a);
  const mes = MESICE.map((nazev, i) => {
    const k = rok + '-' + String(i + 1).padStart(2, '0');
    const vs = nav.filter(x => x.den.startsWith(k)), os = obj.filter(x => x.den.startsWith(k));
    return { nazev, k, visits: sum(vs, 'visits'), visitors: sum(vs, 'visitors'), views: sum(vs, 'views'),
      esh: esh.filter(x => x.den.startsWith(k)).length, obj: os.length, bez: sum(os, 'bez') };
  });
  const tot = mes.reduce((a, m) => { for (const k in m) if (typeof m[k] === 'number') a[k] = (a[k] || 0) + m[k]; return a; }, {});
  const tv = nav.find(x => x.den === dnes) || {};
  // posledních 30 dní
  const [Y, M, D] = dnes.split('-').map(Number);
  const dny = Array.from({ length: 30 }, (_, i) => pragueDay(new Date(Date.UTC(Y, M - 1, D - 29 + i, 12))));
  const d30 = dny.map(d => ({ den: d, ...(nav.find(x => x.den === d) || {}) }));
  const s30 = { visits: sum(d30, 'visits'), visitors: sum(d30, 'visitors'), views: sum(d30, 'views') };
  const max30 = Math.max(1, ...d30.map(x => Number(x.views) || 0));
  const maxV = Math.max(1, ...mes.map(m => m.visits));
  const prvni = nav.map(x => x.den).sort()[0];
  let noStats = false; try { noStats = !!localStorage.getItem(NOSTATS); } catch (e) {}

  root.innerHTML = `
    <style>
      .st-graf{display:grid;grid-template-columns:repeat(30,minmax(0,1fr));gap:3px;align-items:end;height:140px;padding-top:6px}
      .st-graf div{position:relative;display:flex;flex-direction:column;justify-content:flex-end;height:100%}
      .st-graf i{display:block;border-radius:4px 4px 0 0;background:linear-gradient(180deg,#f6a35c,var(--or));min-height:2px}
      .st-graf i.v{position:absolute;left:25%;right:25%;bottom:0;background:var(--ink);opacity:.55;border-radius:3px 3px 0 0}
      .st-osa{display:flex;justify-content:space-between;font-size:12px;color:var(--soft);margin-top:4px}
      .st-leg{display:flex;gap:14px;font-size:13px;color:var(--soft);flex-wrap:wrap}
      .st-leg span::before{content:"";display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px;background:var(--or)}
      .st-leg span.v::before{background:var(--ink);opacity:.55}
      .st-tab td,.st-tab th{white-space:nowrap}.st-tab tbody tr{cursor:default}.st-tab tbody tr:hover{background:none}
      .st-bar{position:relative;min-width:120px;height:20px;display:flex;align-items:center}
      .st-bar i{position:absolute;left:0;top:3px;bottom:3px;background:var(--orsoft);border:1px solid var(--orline);border-radius:4px}
      .st-bar span{position:relative;padding-left:6px;font-weight:600;font-variant-numeric:tabular-nums}
    </style>
    ${chyby.length ? `<p class="msg err">Část dat nelze načíst: ${esc(chyby[0])}</p>` : ''}
    <div class="kpis">
      <div class="kpi"><b>${cis(tv.visits)}</b><span>návštěv dnes · ${cis(tv.visitors)} návštěvníků · ${cis(tv.views)} zobrazení</span></div>
      <div class="kpi"><b>${cis(s30.visits)}</b><span>návštěv za 30 dní · ${cis(s30.visitors)} návštěvníků · ${cis(s30.views)} zobrazení</span></div>
      <div class="kpi"><b>${cis(tot.visits)}</b><span>návštěv v roce ${rok} · ${cis(tot.views)} zobrazení</span></div>
      <div class="kpi"><b>${pct(tot.esh || 0, tot.visits)}</b><span>konverze ${rok} (objednávky z e-shopu / návštěvy)</span></div>
    </div>
    <div class="card stack">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">Posledních 30 dní</h2>
        <div class="st-leg"><span>zobrazení stránek</span><span class="v">návštěvy</span></div></div>
      <div class="st-graf" role="img" aria-label="Návštěvy a zobrazení za posledních 30 dní">${d30.map(x => `<div title="${esc(czDen(x.den))}: ${cis(x.visits)} návštěv, ${cis(x.visitors)} návštěvníků, ${cis(x.views)} zobrazení">
        <i style="height:${(Number(x.views) || 0) / max30 * 100}%"></i><i class="v" style="height:${(Number(x.visits) || 0) / max30 * 100}%"></i></div>`).join('')}</div>
      <div class="st-osa"><span>${esc(czDen(dny[0]))}</span><span>dnes</span></div>
    </div>
    <div class="card stack" style="margin-top:20px">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">Návštěvnost po měsících</h2>
        <div><label for="stRok" class="sr">Rok</label><select id="stRok">${roky.map(y => `<option${y === rok ? ' selected' : ''}>${y}</option>`).join('')}</select></div></div>
      <div class="scroll"><table class="st-tab">
        <thead><tr><th>Měsíc</th><th>Návštěvy</th><th class="r">Návštěvníci</th><th class="r">Zobrazení</th><th class="r">Stránek / návštěvu</th><th class="r">Objednávky z e-shopu</th><th class="r">Konverze</th><th class="r">Objednávky celkem</th><th class="r">Obrat bez DPH</th></tr></thead>
        <tbody>${mes.map(m => {
          const bud = m.k > tedM, p = v => bud ? '–' : v;
          return `<tr style="${bud ? 'opacity:.4' : m.k === tedM ? 'background:var(--orsoft)' : ''}">
            <td><b>${m.nazev}</b></td>
            <td><div class="st-bar"><i style="width:${m.visits / maxV * 100}%"></i><span>${p(cis(m.visits))}</span></div></td>
            <td class="r">${p(cis(m.visitors))}</td><td class="r">${p(cis(m.views))}</td>
            <td class="r">${p(m.visits ? (m.views / m.visits).toLocaleString('cs-CZ', { maximumFractionDigits: 1 }) : '–')}</td>
            <td class="r">${p(m.esh)}</td><td class="r">${p(pct(m.esh, m.visits))}</td>
            <td class="r">${p(m.obj)}</td><td class="r">${p(kc(Math.round(m.bez)))}</td></tr>`;
        }).join('')}
          <tr style="font-weight:700;border-top:2px solid var(--ink)"><td>Celkem ${rok}</td><td>${cis(tot.visits)}</td><td class="r">${cis(tot.visitors)}</td><td class="r">${cis(tot.views)}</td>
            <td class="r">${tot.visits ? (tot.views / tot.visits).toLocaleString('cs-CZ', { maximumFractionDigits: 1 }) : '–'}</td>
            <td class="r">${tot.esh || 0}</td><td class="r">${pct(tot.esh || 0, tot.visits)}</td><td class="r">${tot.obj || 0}</td><td class="r">${kc(Math.round(tot.bez || 0))}</td></tr>
        </tbody></table></div>
    </div>
    <p class="muted" style="font-size:13px;line-height:1.6">
      Návštěvy počítá web sám od ${prvni ? esc(czDen(prvni)) : 'nasazení počítadla'}. Návštěva = otevření webu v prohlížeči (nová karta nebo nový den), návštěvník = jiný prohlížeč v daném dni
      (za měsíc se sčítají denní hodnoty), zobrazení = každá načtená stránka. Nepočítají se roboti, kopie webu mimo agrifim.cz ani prohlížeč, ve kterém jste přihlášen jako admin.
      Ukládají se jen denní součty, bez IP adres a bez cookies. Objednávky z e-shopu = odeslané zákazníkem (bez zrušených), objednávky celkem a obrat = záložka Objednávky (bez storna).
    </p>
    <label class="check"><input type="checkbox" id="stNo"${noStats ? ' checked' : ''}><span>Nepočítat návštěvy z tohoto prohlížeče <small class="muted">(zapne se samo po přihlášení do administrace)</small></span></label>`;
  root.querySelector('#stRok').addEventListener('change', e => { rok = +e.target.value; vykresli(chyby); });
  root.querySelector('#stNo').addEventListener('change', e => { try { if (e.target.checked) localStorage.setItem(NOSTATS, '1'); else localStorage.removeItem(NOSTATS); } catch (err) {} });
}
