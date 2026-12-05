# agrifim.cz – web AGRIFIM (větev agrifim-eshop)

Díly na zpracování půdy, FIMAS s.r.o. Stavěno stejně jako adrparts.cz (větev `adrparts-eshop`):
Cloudflare DNS → Firebase Hosting, Firestore, Firebase Auth, e-maily přes Cloud Function.
Návrh funkcí (admin, nabídky, fixní ceny zákazníků): https://claude.ai/artifact/AYFDW7CYHpkzAr3raNcbqu

Stav: **kostra**. Úvodní stránka s bannerem, patičkou FIMAS a tiráží; e-shop, účty a admin se doplňují.

- `public/index.html` – web (zatím statická úvodní stránka)
- `public/sw.js`, `public/manifest.json` – PWA (při změně chování zvednout `CACHE_NAME`)
- `public/video/` – banner (service worker ho neukládá, kvůli iPhonu)
- `deploy_hosting.py` – nasazení přes Firebase Hosting REST API, umí i první nasazení
- `firestore.rules` – pravidla databáze: schválení zákazníků (`approvals`), ceníky 5 kategorií (`priceLists/A..E`), fixní ceny zákazníků (`customerPrices`), `priceHistory`, nabídky

## Jednorázové založení (dělá Pavel ve svých účtech)

1. Cloudflare → Add a domain → `agrifim.cz` (Free). Ve Wedosu přepnout nameservery na ty od Cloudflare.
2. Firebase Console → nový projekt `agrifim` (region europe-west1) → Hosting → Get started.
3. Firestore Database → vytvořit (europe-west1) → Rules → vložit `firestore.rules` → Publish.
4. Authentication → Email/Password zapnout → Settings → Authorized domains → přidat `agrifim.cz` a `www.agrifim.cz`.
5. Hosting → Add custom domain → `agrifim.cz`; záznamy A a TXT, které Firebase ukáže, zadat v Cloudflare jako **Proxied**, SSL/TLS **Full**.

## Nasazení (Google Cloud Shell, projekt agrifim)

```
git clone -b agrifim-eshop --depth 1 https://github.com/pajulinux-hash/fimas-web.git agrifim-deploy
cd agrifim-deploy && python3 deploy_hosting.py --dry-run   # jen ukáže změny
python3 deploy_hosting.py
```

Jiný projekt nebo site: `AGRIFIM_PROJECT=... AGRIFIM_SITE=... python3 deploy_hosting.py`.
Po nasazení, když se změna neukáže: Cloudflare → Caching → Purge Everything.

## Ceny

- Ceny vidí jen registrovaný zákazník s ověřeným e-mailem, kterého admin schválí a přidělí mu jednu z 5 cenových kategorií (A–E).
- Pořadí ceny: fixní cena zákazníka (platná) → ceník jeho kategorie. Veřejný `data.json` ceny neobsahuje.
- Koncové ceny pro veřejnost jsou připravené jako `priceLists/public`, zatím skryté pravidlem.
- Při registraci zákazník vyplní krátký dotazník (velký zemědělský podnik / malá farma / obchodník). Admin podle něj přidělí cenovou hladinu.
- Navenek se ceny zatím nezobrazují.
- Interní karta zákazníka (`customerAdmin`): bonita, platební morálka, splatnost, limit – vidí jen admin.
- Admin: pajulinux@gmail.com (ověřený e-mail).

## Oblíbené, sklad, odběr, dodavatelé (2026-12-05)

- Oblíbené díly: srdíčko u dílu, seznam v liště („Oblíbené“) a v účtu zákazníka. Nepřihlášenému se drží v prohlížeči, po přihlášení se uloží do `favorites/{uid}`. Admin je vidí v kartě zákazníka.
- Sklad: počet kusů je jen v `productAdmin/{id}.skladem`, zákazník vidí `products/{id}.naSklade` (Skladem ano/ne).
- Doprava: sekce „Přijeďte si pro díly“ (osobní odběr zdarma), vlastní rozvoz nemáme.
- Admin → Objednávky dodavatelům: adresář `suppliers`, objednávky `supplierOrders` (OD{rok}-001), tisk/PDF, e-mail, naskladnění přičte kusy do `productAdmin.skladem`.
- Po nasazení nahrát i pravidla: `firebase deploy --only firestore:rules`.

## Zásady

- Hesla a klíče nikdy do repozitáře ani do chatu, jen do Secret Manageru.
- Zákaznické ceny jen v kolekcích, kam zapisuje admin; cenu objednávky počítá server, ne prohlížeč.
