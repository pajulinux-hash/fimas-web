"""adr-vseproagro-sync – noční převod exportu vseproagro.cz do dat adrparts.cz (nahrazuje scraper obchod.fimas.cz).

Zdroj:  https://vseproagro.cz/export/adrparts.json  (generated, source, categories[], products[])
Výstup do gs://adr-fimas-katalog/<prefix>:
  data.json          – dosavadní formát (1 řádek = 1 zařazení do kategorie) + nová pole dn, sku, stock_status, stock_text,
                       price_on_request, source → web se chová stejně
  adr-details.json   – parametry, fotky, číslo FIMAS (sku), popis, související díly podle d-čísla
                       + statické části ze static/adr-static.json (rozkresy typů, katalogové tabulky, filtry, štítek)
  sync-status.json   – výsledek posledního běhu
Bezpečnost: když stažení selže, JSON je neplatný nebo má < MIN_PRODUCTS produktů, NIC se nepřepíše
            (zůstanou poslední funkční data) a na ALERT_EMAIL odejde upozornění.
Volání:  GET/POST /            → ostrá data (prefix "")      – Cloud Scheduler adr-daily-scrape
         GET ?target=preview   → náhled (prefix "preview/")
"""
import json, os, re, smtplib, time, urllib.request
from datetime import datetime, timezone
from email.mime.text import MIMEText
from email.utils import formataddr

import functions_framework
import nh3
from google.cloud import storage

EXPORT_URL = os.environ.get('EXPORT_URL', 'https://vseproagro.cz/export/adrparts.json')
BUCKET = os.environ.get('BUCKET_NAME', 'adr-fimas-katalog')
MIN_PRODUCTS = int(os.environ.get('MIN_PRODUCTS', '290'))
ALERT_EMAIL = os.environ.get('ALERT_EMAIL', 'adr@fimas.cz')
STATIC_PATH = 'static/adr-static.json'
ROOT = 'ADR, COLAERT ESSIEUX'

ALLOWED_TAGS = {'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'span', 'div', 'hr',
                'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote',
                'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
                'img', 'a', 'figure', 'figcaption'}
ALLOWED_ATTRS = {'img': {'src', 'alt', 'width', 'height', 'title'}, 'a': {'href', 'title'},
                 'td': {'colspan', 'rowspan', 'align'}, 'th': {'colspan', 'rowspan', 'align', 'scope'},
                 'col': {'span'}, 'colgroup': {'span'}, '*': {'title'}}


def clean_html(html):
    if not html:
        return ''
    out = nh3.clean(html, tags=ALLOWED_TAGS, attributes=ALLOWED_ATTRS, url_schemes={'http', 'https', 'mailto', 'tel'},
                    link_rel='noopener noreferrer', set_tag_attribute_values={'a': {'target': '_blank'}, 'img': {'loading': 'lazy'}})
    return out.strip()


def fmt_price(v):
    """1344 → '1 344,00 CZK' (formát dosavadního data.json)."""
    s = f'{float(v):,.2f}'.replace(',', ' ').replace('.', ',')
    return s + ' CZK'


def fetch_export():
    req = urllib.request.Request(EXPORT_URL + ('&' if '?' in EXPORT_URL else '?') + 't=' + str(int(time.time())),
                                 headers={'User-Agent': 'adrparts.cz sync (FIMAS)', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        raw = r.read()
    ex = json.loads(raw.decode('utf-8'))
    prods = ex.get('products')
    if not isinstance(prods, list) or not isinstance(ex.get('categories'), list):
        raise ValueError('export nemá products[] / categories[]')
    prods = [p for p in prods if p.get('visible', True)]
    if len(prods) < MIN_PRODUCTS:
        raise ValueError(f'export má jen {len(prods)} produktů (minimum {MIN_PRODUCTS})')
    for p in prods[:5]:
        for k in ('id', 'name', 'url', 'categories', 'stock'):
            if k not in p:
                raise ValueError(f'produktu {p.get("id")} chybí pole {k}')
    ex['products'] = prods
    return ex


def key_of(p):
    """Klíč pro napojení na dosavadní záznamy = d-číslo z obchod.fimas.cz; nový díl bez něj dostane v<id>."""
    dn = p.get('obchod_dn')
    return str(dn) if dn not in (None, '') else 'v' + re.sub(r'[^A-Za-z0-9]', '', str(p['id']))


def build(ex, static):
    prods = ex['products']
    keys = {str(p['id']): key_of(p) for p in prods}
    by_id = {str(p['id']): p for p in prods}
    rows, details, desc = [], {}, {}
    n = 0
    for p in prods:
        k = keys[str(p['id'])]
        price = p.get('price')
        on_req = price is None
        st = (p.get('stock') or {})
        status = st.get('status') or 'neni'
        images = [u for u in (p.get('images') or []) if isinstance(u, str) and u.startswith('http')]
        oem = [o for o in (p.get('oem') or []) if o]
        paths = [c for c in (p.get('categories') or []) if isinstance(c, list) and c]
        cats, parent_of = [], {}
        for path in paths:
            leaf = path[-1]
            if leaf not in cats:
                cats.append(leaf)
                parent_of[leaf] = path[-2] if len(path) >= 2 else ''
        if not cats:
            cats = [ROOT]
        for leaf in cats:
            n += 1
            rows.append({
                'id': str(n), 'dn': k, 'sku': p.get('sku') or '', 'pid': str(p['id']),
                'name': p.get('name') or '', 'subtitle': p.get('subtitle') or '',
                'price': '' if on_req else fmt_price(price), 'price_vat': None if on_req else p.get('price_vat'),
                'price_on_request': on_req,
                'stock': 'skladem' if status == 'skladem' else 'není skladem',
                'stock_status': status, 'stock_text': st.get('text') or '',
                'image': images[0] if images else '',
                'category': leaf, 'parent': parent_of.get(leaf, ''), 'url': p.get('url') or '',
                'description': f'Kategorie: {leaf}\nČíslo dílu: {", ".join(oem)}' if oem else f'Kategorie: {leaf}',
                'source': 'vseproagro.cz',
            })
        d = {'n': p.get('sku') or '', 'i': images[0] if images else '', 'u': p.get('url') or ''}
        if images[1:]:
            d['g'] = images[1:]
        params = [[str(a), str(b)] for a, b in (x for x in (p.get('params') or []) if isinstance(x, list) and len(x) == 2)]
        if params:
            d['p'] = params
        if oem:
            d['o'] = oem
        if p.get('unit'):
            d['un'] = p['unit']
        html = clean_html(p.get('description_html') or '')
        if not html:
            html = (static.get('descOld') or {}).get(k, '')      # původní popis (obrázky už na storage.googleapis.com)
        if html:
            desc[k] = html
            d['d'] = k
        rel = []
        for rid in p.get('related') or []:
            q = by_id.get(str(rid))
            if not q:
                continue
            qi = [u for u in (q.get('images') or []) if isinstance(u, str)]
            qs = (q.get('stock') or {}).get('status') == 'skladem'
            rel.append([keys[str(q['id'])], q.get('name') or '', qi[0] if qi else '', q.get('price'), qs, q.get('url') or ''])
        if rel:
            d['r'] = rel
        details[k] = d
    det = {
        'generated': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'source': 'vseproagro.cz export ' + str(ex.get('generated') or ''),
        'products': details, 'desc': desc,
    }
    for part in ('cat', 'typeImg', 'emptyTypes', 'facets', 'guide', 'katalog'):
        if part in static:
            det[part] = static[part]
    return rows, det


def alert(subject, text):
    user, pwd = os.environ.get('SMTP_USER', ''), os.environ.get('SMTP_PASS', '')
    if not (user and pwd and ALERT_EMAIL):
        print('ALERT (bez e-mailu):', subject, text)
        return
    try:
        msg = MIMEText(text, 'plain', 'utf-8')
        msg['From'] = formataddr(('adrparts.cz – noční aktualizace', user))
        msg['To'] = ALERT_EMAIL
        msg['Subject'] = subject
        with smtplib.SMTP('smtp.gmail.com', 587, timeout=30) as s:
            s.starttls()
            s.login(user, pwd)
            s.sendmail(user, [a.strip() for a in ALERT_EMAIL.split(',')], msg.as_string())
    except Exception as e:  # noqa
        print('ALERT e-mail se nepodařilo odeslat:', repr(e))


def put_json(bucket, path, obj, cache='no-cache'):
    b = bucket.blob(path)
    b.cache_control = cache
    b.upload_from_string(json.dumps(obj, ensure_ascii=False, separators=(',', ':')), content_type='application/json; charset=utf-8')


@functions_framework.http
def sync(request):
    target = (request.args.get('target') or '').strip()
    prefix = 'preview/' if target == 'preview' else ''
    t0 = time.time()
    bucket = storage.Client().bucket(BUCKET)
    try:
        ex = fetch_export()
    except Exception as e:  # noqa
        msg = f'Export z vseproagro.cz se nepodařilo použít: {e}. Data na adrparts.cz zůstala z posledního úspěšného běhu.'
        print('SYNC ERROR:', msg)
        put_json(bucket, prefix + 'sync-status.json', {'ok': False, 'at': datetime.now(timezone.utc).isoformat(), 'error': str(e)})
        alert('[adrparts.cz] Noční aktualizace dat SELHALA', msg + f'\nZdroj: {EXPORT_URL}')
        return (json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False), 500, {'Content-Type': 'application/json'})
    try:
        static = json.loads(bucket.blob(STATIC_PATH).download_as_bytes())
    except Exception as e:  # noqa
        print('static/adr-static.json nenačten:', repr(e))
        static = {}
    rows, det = build(ex, static)
    put_json(bucket, prefix + 'data.json', rows)
    put_json(bucket, prefix + 'adr-details.json', det)
    status = {'ok': True, 'at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'export_generated': ex.get('generated'),
              'products': len(ex['products']), 'rows': len(rows), 'seconds': round(time.time() - t0, 1), 'static': bool(static)}
    put_json(bucket, prefix + 'sync-status.json', status)
    print('SYNC OK', json.dumps(status, ensure_ascii=False))
    return (json.dumps(status, ensure_ascii=False), 200, {'Content-Type': 'application/json'})
