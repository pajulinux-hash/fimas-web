// Oblíbené díly zákazníka agrifim.cz
// Nepřihlášený: seznam v prohlížeči (localStorage). Přihlášený: favorites/{uid} = { items: [productId…], updatedAt }.
// Po přihlášení se seznam z prohlížeče přidá k uloženému v účtu, takže se nic neztratí.
import { auth, db, onAuthStateChanged, doc, getDoc, setDoc, serverTimestamp } from './fb.js';

const KLIC = 'agrifim-oblibene';
const MAX = 500;
let items = [], uid = null, pripraveno = null;
const posluchaci = new Set();

const lokalni = () => { try { const v = JSON.parse(localStorage.getItem(KLIC) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
const ulozLokalne = l => { try { l.length ? localStorage.setItem(KLIC, JSON.stringify(l)) : localStorage.removeItem(KLIC); } catch {} };
const oznam = () => posluchaci.forEach(f => { try { f(items.slice()); } catch {} });

async function ulozit() {
  if (uid) {
    try { await setDoc(doc(db, 'favorites', uid), { items, updatedAt: serverTimestamp() }); }
    catch { ulozLokalne(items); }
  } else ulozLokalne(items);
}

pripraveno = new Promise(res => {
  let prvni = true;
  onAuthStateChanged(auth, async u => {
    uid = u?.emailVerified ? u.uid : null;
    const loc = lokalni();
    if (uid) {
      let ulozene = [];
      try { ulozene = (await getDoc(doc(db, 'favorites', uid))).data()?.items || []; } catch {}
      items = [...new Set([...ulozene, ...loc])].slice(0, MAX);
      if (loc.length) { await ulozit(); ulozLokalne([]); }
    } else items = loc;
    oznam();
    if (prvni) { prvni = false; res(); }
  });
});

export const oblibene = {
  ready: () => pripraveno,
  list: () => items.slice(),
  has: id => items.includes(id),
  prihlasen: () => !!uid,
  async toggle(id) {
    items = items.includes(id) ? items.filter(x => x !== id) : [id, ...items].slice(0, MAX);
    oznam();
    await ulozit();
    return items.includes(id);
  },
  async remove(id) { if (!items.includes(id)) return; items = items.filter(x => x !== id); oznam(); await ulozit(); },
  on(f) { posluchaci.add(f); f(items.slice()); return () => posluchaci.delete(f); }
};

export const SRDCE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
