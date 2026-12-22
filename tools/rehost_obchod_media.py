#!/usr/bin/env python3
"""Jednorázově (před zrušením obchod.fimas.cz): odstraní závislost statického obsahu adrparts.cz na obchod.fimas.cz.

Vstup:  aktuální https://adr-fimas.web.app/adr-details.json a adr-katalog.json (snímek z obchod.fimas.cz)
        + export https://vseproagro.cz/export/adrparts.json (mapa d-číslo → adresa produktu na vseproagro.cz)
Kroky:  1) najde všechny obrázky z obchod.fimas.cz (rozkresy typů, katalogové tabulky, popisy, štítek),
        2) stáhne je a nahraje do gs://adr-fimas-katalog/media/obchod/…,
        3) přepíše adresy obrázků na storage.googleapis.com a odkazy na stránky obchod.fimas.cz na vseproagro.cz,
        4) uloží gs://adr-fimas-katalog/static/adr-static.json (cat, typeImg, emptyTypes, facets, guide, katalog,
           descOld = původní popisy podle d-čísla) a static/adr-katalog.json.
Spouštět v Cloud Shellu v ~/adrparts-deploy:  python3 tools/rehost_obchod_media.py [--dry-run]
"""
import hashlib, json, os, re, subprocess, sys, urllib.parse, urllib.request

BUCKET = 'adr-fimas-katalog'
PUB = f'https://storage.googleapis.com/{BUCKET}'
SRC = 'https://adr-fimas.web.app'
EXPORT = 'https://vseproagro.cz/export/adrparts.json'
# obchod.fimas.cz z Cloud Shellu neodpovídá (blokuje IP) → obrázky přes proxy funkce adr-email-sender (?img=), ta projde
PROXY = 'https://europe-west1-adr-fimas.cloudfunctions.net/adr-email-sender?img='
WORK = os.path.expanduser('~/rehost')
DRY = '--dry-run' in sys.argv
UA = {'User-Agent': 'Mozilla/5.0 (FIMAS adrparts.cz content backup)'}
IMG_RE = re.compile(r'https?://obchod\.fimas\.cz/[^"\'\s<>)\\]+?\.(?:jpe?g|png|gif|webp|svg)(?![\w%])', re.I)
LINK_RE = re.compile(r'https?://obchod\.fimas\.cz(?:/[^"\'\s<>)\\]*)?', re.I)


def get(url, binary=False):
    url = urllib.parse.quote(url, safe=':/?&=%#~+@,;!$\'()*[]')   # diakritika v adrese obrázku
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        b = r.read()
    return b if binary else json.loads(b.decode('utf-8'))


def local_name(url):
    path = urllib.parse.unquote(urllib.parse.urlparse(url).path).lstrip('/')
    base, ext = os.path.splitext(path)
    safe = re.sub(r'[^A-Za-z0-9._/-]+', '_', base).strip('_')[:120]
    h = hashlib.sha1(url.encode()).hexdigest()[:8]
    return f'{safe}-{h}{ext.lower()}'


def main():
    os.makedirs(os.path.join(WORK, 'media'), exist_ok=True)
    det = get(SRC + '/adr-details.json?nocache=1')
    kat = get(SRC + '/adr-katalog.json?nocache=1')
    ex = get(EXPORT)
    by_dn = {str(p['obchod_dn']): p['url'] for p in ex['products'] if p.get('obchod_dn')}
    cat_url = {c['name']: c['url'] for c in ex['categories'] if c.get('url')}
    print('export:', len(ex['products']), 'produktů, d-čísel:', len(by_dn))

    desc_old = {}
    for dn, p in (det.get('products') or {}).items():
        key = p.get('d')
        if key is not None and det.get('desc') and str(key) in det['desc']:
            desc_old[dn] = det['desc'][str(key)]
    static_raw = {
        'generated': det.get('generated'), 'source': 'snímek starého e-shopu (22. 12. 2026), obrázky přesunuty na storage.googleapis.com',
        'cat': det.get('cat') or {}, 'typeImg': det.get('typeImg') or {}, 'emptyTypes': det.get('emptyTypes') or [],
        'facets': det.get('facets') or {}, 'guide': det.get('guide') or '', 'katalog': det.get('katalog') or [],
        'descOld': desc_old,
    }
    blob = json.dumps(static_raw, ensure_ascii=False) + json.dumps(kat, ensure_ascii=False)
    imgs = sorted(set(m.group(0) for m in IMG_RE.finditer(blob)))
    print('obrázků z obchod.fimas.cz:', len(imgs))

    mapping, failed = {}, []

    def one(u):
        name = local_name(u)
        dest = os.path.join(WORK, 'media', name)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        try:
            if not os.path.exists(dest):
                b = get(PROXY + urllib.parse.quote(urllib.parse.quote(u, safe=':/%'), safe=''), binary=True)
                if len(b) < 100:
                    raise ValueError('prázdný soubor')
                open(dest, 'wb').write(b)
            return u, f'{PUB}/media/obchod/{urllib.parse.quote(name)}', None
        except Exception as e:  # noqa
            return u, None, repr(e)[:80]

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, (u, new_url, err) in enumerate(pool.map(one, imgs), 1):
            if new_url:
                mapping[u] = new_url
            else:
                failed.append((u, err))
            if i % 50 == 0:
                print(f'  {i}/{len(imgs)}', flush=True)
    print('staženo:', len(mapping), '| chyby:', len(failed))
    for u, e in failed[:20]:
        print('   CHYBA', u, e)

    def fix_text(s):
        if not isinstance(s, str) or 'obchod.fimas.cz' not in s:
            return s
        s = IMG_RE.sub(lambda m: mapping.get(m.group(0), m.group(0)), s)

        def link(m):
            u = m.group(0)
            if u in mapping or 'storage.googleapis.com' in u:
                return u
            d = re.search(r'-d(\d+)\.htm', u)
            if d and d.group(1) in by_dn:
                return by_dn[d.group(1)]
            if re.search(r'-c23[_.]', u) or 'ADR-COLAERT' in u:
                return cat_url.get('ADR, COLAERT ESSIEUX', 'https://vseproagro.cz/')
            return 'https://vseproagro.cz/'
        return LINK_RE.sub(link, s)

    def walk(o):
        if isinstance(o, dict):
            return {k: walk(v) for k, v in o.items()}
        if isinstance(o, list):
            return [walk(v) for v in o]
        return fix_text(o)

    static = walk(static_raw)
    kat2 = walk(kat)
    left = len(re.findall(r'obchod\.fimas\.cz', json.dumps(static, ensure_ascii=False) + json.dumps(kat2, ensure_ascii=False)))
    print('zbývající zmínky obchod.fimas.cz po přepisu:', left)
    os.makedirs(os.path.join(WORK, 'static'), exist_ok=True)
    json.dump(static, open(os.path.join(WORK, 'static', 'adr-static.json'), 'w'), ensure_ascii=False)
    json.dump(kat2, open(os.path.join(WORK, 'static', 'adr-katalog.json'), 'w'), ensure_ascii=False)
    json.dump({'mapping': mapping, 'failed': failed}, open(os.path.join(WORK, 'rehost-map.json'), 'w'), ensure_ascii=False, indent=1)
    print('adr-static.json', os.path.getsize(os.path.join(WORK, 'static', 'adr-static.json')) // 1024, 'kB')
    if DRY:
        print('DRY RUN – nic nenahráno do bucketu.')
        return
    subprocess.check_call(['gsutil', '-q', '-m', '-h', 'Cache-Control:public, max-age=604800', 'cp', '-r',
                           os.path.join(WORK, 'media', '*'), f'gs://{BUCKET}/media/obchod/'])
    subprocess.check_call(['gsutil', '-q', '-h', 'Cache-Control:no-cache', 'cp',
                           os.path.join(WORK, 'static', 'adr-static.json'), os.path.join(WORK, 'static', 'adr-katalog.json'),
                           f'gs://{BUCKET}/static/'])
    subprocess.check_call(['gsutil', '-q', 'cp', os.path.join(WORK, 'rehost-map.json'), f'gs://{BUCKET}/static/'])
    print('HOTOVO – nahráno do gs://%s/media/obchod/ a static/' % BUCKET)


if __name__ == '__main__':
    main()
