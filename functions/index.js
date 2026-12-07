// AGRIFIM – automatická e-mailová oznámení na agrifim@fimas.cz
// Spouští je zápisy ve Firestore, web nic posílat nemusí:
//   users/{uid} vytvořen            → nová registrace (čeká na schválení)
//   orderRequests/{id} vytvořen     → objednávka z e-shopu (z nabídky nebo z nákupního seznamu)
//   orderRequests/{id} → zrusena     → zákazník objednávku zrušil
//   offers/{id} odeslana → prijata/odmitnuta → zákazník reagoval na nabídku
// Heslo k SMTP je jen v Secret Manageru (AGRIFIM_SMTP_PASS), vkládá ho Pavel.
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const { defineString, defineInt, defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const nodemailer = require('nodemailer');
const sablony = require('./mail');

const REGION = process.env.FUNCTION_REGION || 'europe-west1';   // musí odpovídat umístění Firestore
setGlobalOptions({ region: REGION, maxInstances: 2, memory: '256MiB' });

const SMTP_HOST = defineString('SMTP_HOST', { default: 'smtp.gmail.com', description: 'SMTP server odesílací schránky' });
const SMTP_PORT = defineInt('SMTP_PORT', { default: 587, description: '587 = STARTTLS, 465 = SSL' });
const SMTP_USER = defineString('SMTP_USER', { description: 'Přihlašovací jméno (e-mail) odesílací schránky' });
const NOTIFY_EMAIL = defineString('NOTIFY_EMAIL', { default: 'agrifim@fimas.cz', description: 'Kam chodí oznámení' });
const SMTP_PASS = defineSecret('AGRIFIM_SMTP_PASS');

let transport;
async function poslat(zprava, popis) {
  if (!transport) {
    const port = SMTP_PORT.value();
    transport = nodemailer.createTransport({
      host: SMTP_HOST.value(), port, secure: port === 465,
      auth: { user: SMTP_USER.value(), pass: SMTP_PASS.value() }
    });
  }
  const info = await transport.sendMail({
    from: { name: 'AGRIFIM e-shop', address: SMTP_USER.value() },
    to: NOTIFY_EMAIL.value(),
    replyTo: zprava.replyTo,
    subject: zprava.subject, html: zprava.html, text: zprava.text
  });
  logger.info('Oznámení odesláno', { popis, messageId: info.messageId });
}

const opts = doc => ({ document: doc, secrets: [SMTP_PASS], retry: false });

exports.agrifimRegistrace = onDocumentCreated(opts('users/{uid}'), async ev => {
  const u = ev.data?.data(); if (!u) return;
  await poslat(sablony.registrace(u), 'registrace ' + ev.params.uid);
});

exports.agrifimObjednavka = onDocumentCreated(opts('orderRequests/{id}'), async ev => {
  const o = ev.data?.data(); if (!o) return;
  await poslat(sablony.objednavka(o, ev.params.id), 'objednávka ' + ev.params.id);
});

exports.agrifimObjednavkaZmena = onDocumentUpdated(opts('orderRequests/{id}'), async ev => {
  const pred = ev.data?.before.data(), po = ev.data?.after.data();
  if (!pred || !po || pred.status === po.status || po.status !== 'zrusena') return;
  await poslat(sablony.zrusena(po, ev.params.id), 'zrušení ' + ev.params.id);
});

exports.agrifimNabidka = onDocumentUpdated(opts('offers/{id}'), async ev => {
  const pred = ev.data?.before.data(), po = ev.data?.after.data();
  if (!pred || !po || pred.status !== 'odeslana' || !['prijata', 'odmitnuta'].includes(po.status)) return;
  await poslat(sablony.nabidka(po, po.status), 'nabídka ' + ev.params.id);
});
