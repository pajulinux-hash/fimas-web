// Počítadlo návštěv agrifim.cz (jako na adrparts.cz): Firestore visits/{RRRR-MM-DD} = { visits, visitors, views }
//   visitors = různé prohlížeče za den, visits = návštěvy (relace prohlížeče), views = zobrazené stránky.
// Ukládají se jen denní součty, žádná IP adresa ani identifikátor. Pravidla Firestore dovolí přičíst jen +1.
// Nepočítá prohlížeč admina (agri_nostats), roboty ani kopie webu mimo agrifim.cz.
import { auth, db, isAdminUser, onAuthStateChanged, doc, setDoc, increment, pragueDay, NOSTATS } from './fb.js';

const HOSTY = ['agrifim.cz', 'www.agrifim.cz', 'agrifim-8743f.web.app', 'agrifim-8743f.firebaseapp.com'];

function zapocitej() {
  try {
    if (!HOSTY.includes(location.hostname)) return;
    if (localStorage.getItem(NOSTATS)) return;
    if (/bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i.test(navigator.userAgent || '') || navigator.webdriver) return;
    const den = pragueDay(), upd = { views: increment(1) };
    if (sessionStorage.getItem('agri_visit') !== den) { sessionStorage.setItem('agri_visit', den); upd.visits = increment(1); }
    if (localStorage.getItem('agri_seen_day') !== den) { localStorage.setItem('agri_seen_day', den); upd.visitors = increment(1); }
    setDoc(doc(db, 'visits', den), upd, { merge: true }).catch(() => {});
  } catch (e) {}
}

// Počkat, až Firebase zjistí přihlášeného uživatele: admina nepočítat a jeho prohlížeč si zapamatovat
let hotovo = false;
const stop = onAuthStateChanged(auth, u => {
  if (hotovo) return;
  hotovo = true;
  setTimeout(() => stop(), 0);
  if (isAdminUser(u)) { try { localStorage.setItem(NOSTATS, '1'); } catch (e) {} return; }
  setTimeout(zapocitej, 400);
});
