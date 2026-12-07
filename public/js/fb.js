// Společné napojení na Firebase pro agrifim.cz (přihlášení, databáze)
// Konfigurace webové aplikace není tajná; přístup k datům hlídají pravidla Firestore.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, signOut, GoogleAuthProvider, signInWithPopup
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, orderBy, serverTimestamp, writeBatch, addDoc, deleteField, increment, runTransaction
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

export const app = initializeApp({
  apiKey: 'AIzaSyAdZrotBEdi_ze6TBSBgvguMWsPPNNqsX0',
  authDomain: 'agrifim-8743f.firebaseapp.com',
  projectId: 'agrifim-8743f',
  storageBucket: 'agrifim-8743f.firebasestorage.app',
  messagingSenderId: '252036527234',
  appId: '1:252036527234:web:5d9d1d8ee695f473e5b09b'
});
export const auth = getAuth(app);
auth.languageCode = 'cs';
export const db = getFirestore(app);

// Stejná adresa musí být v isAdmin() ve firestore.rules
export const ADMIN_EMAILS = ['pajulinux@gmail.com'];
export const isAdminUser = u => !!u && u.emailVerified && ADMIN_EMAILS.includes((u.email || '').toLowerCase());

export const TYPY = {
  'velky-podnik': 'Velký zemědělský podnik',
  'mala-farma': 'Malá farma',
  'obchodnik': 'Obchodník'
};
export const KATEGORIE = ['A', 'B', 'C', 'D', 'E'];
// Zobrazované názvy cenových kategorií (Pavel 5. 12. 2026). Interní kódy A–E a 'public' zůstávají v databázi i v Excelu.
export const NAZVY_KATEGORII = { A: 'VIP', B: 'A+', C: 'A', D: 'B', E: 'C', public: 'Koncový zákazník' };
export const nazevKat = k => NAZVY_KATEGORII[k] ?? k;

// Skupiny sortimentu (stejné jako dlaždice na úvodní stránce) a značky strojů
export const SKUPINY = ['Radlice', 'Odhrnovačky a lišty', 'Hroty a dláta', 'Plazy a patky', 'Disky podmítačů', 'Radličky kypřičů', 'Spojovací materiál'];
export const ZNACKY = ['Amazone', 'Bednar', 'Farmet', 'Horsch', 'Köckerling', 'Kuhn', 'Kverneland', 'Lemken', 'Opall-agri', 'PHX', 'Pöttinger', 'Väderstad', 'Vogel & Noot', 'Zunhammer'];
// ID dokumentu z kódu produktu (Firestore nesmí mít v ID lomítko)
export const idZKodu = kod => String(kod).trim().replace(/[\/\s#?]+/g, '-').slice(0, 120);

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const datum = t => { const d = t?.toDate ? t.toDate() : (t ? new Date(t) : null); return d ? d.toLocaleDateString('cs-CZ') : ''; };
// Den v Praze ve tvaru RRRR-MM-DD (počítadlo návštěv) a značka prohlížeče, který se nemá počítat
export const pragueDay = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(d || new Date());
export const NOSTATS = 'agri_nostats';
export const kc = n => (Number(n) || 0).toLocaleString('cs-CZ', { maximumFractionDigits: 2 }) + ' Kč';

export const chyba = e => ({
  'auth/email-already-in-use': 'Tento e-mail už je registrovaný. Přihlaste se, nebo si nechte poslat nové heslo.',
  'auth/invalid-email': 'E-mail nemá správný tvar.',
  'auth/weak-password': 'Heslo je příliš slabé, použijte aspoň 8 znaků.',
  'auth/invalid-credential': 'Nesprávný e-mail nebo heslo.',
  'auth/wrong-password': 'Nesprávný e-mail nebo heslo.',
  'auth/user-not-found': 'Nesprávný e-mail nebo heslo.',
  'auth/too-many-requests': 'Příliš mnoho pokusů. Zkuste to za chvíli.',
  'auth/popup-closed-by-user': 'Přihlašovací okno bylo zavřeno.',
  'auth/network-request-failed': 'Chyba připojení. Zkontrolujte internet.',
  'permission-denied': 'K této akci nemáte oprávnění.'
}[e?.code] || ('Něco se nepovedlo: ' + (e?.message || e)));

export {
  onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification,
  sendPasswordResetEmail, signOut, GoogleAuthProvider, signInWithPopup,
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, orderBy, serverTimestamp, writeBatch, addDoc, deleteField, increment, runTransaction
};
