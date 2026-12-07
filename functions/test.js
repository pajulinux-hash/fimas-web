// Rychlá kontrola šablon: node test.js
const assert = require('assert');
const m = require('./mail');
const r = m.registrace({ firma: 'ZD <b>\nBcc: x@y.cz', email: 'a@b.cz', typZakaznika: 'mala-farma' });
assert(!/[\r\n]/.test(r.subject), 'předmět bez konce řádku');
assert(!r.html.includes('<b>\n'), 'HTML je escapované');
assert.equal(r.replyTo, 'a@b.cz');
const o = m.objednavka({ zdroj: 'nabidka', offerCislo: 'N2026-001', polozky: [{ kod: 'K', nazev: 'N', mnozstvi: 2, cena: 100.5 }], zakaznik: { email: 'spatny e-mail' } }, 'x');
assert(o.subject.includes('201'), 'celková cena v předmětu');
assert.equal(o.replyTo, undefined, 'neplatný e-mail nejde do Reply-To');
console.log('ok');
