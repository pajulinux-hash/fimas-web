"""adr-lookup – dohledání dílů k číslu nápravy v katalogu výrobce ADR (adrspares.ricambio.net).

GET ?code=AA1VI1VCN003[&key=VI1VC]
  → {"ok":true,"key":"VI1VC","matched":[{"dn":"1938","pos":"7"},…],"other":7,"cached":true}

- Přihlašuje se dealerským účtem FIMAS (Secret Manager: adr-portal-login, adr-portal-password).
- Výsledek portálu se ukládá do Firestore (adrLookup/{klíč typu}, adrCode/{číslo}); kolekce jsou
  pro klienty nepřístupné (firestore.rules → catch-all deny), čte je jen tato funkce.
- Zákazníkovi se vrací NAŠE zboží (d-čísla z obchod.fimas.cz) a seznam zbývajících dílů (kód ADR,
  název z katalogu, ks na nápravu) – rozhodnutí Pavla 17. 12. 2026 (dřív jen jejich počet).
- Šetrnost k portálu: cache podle klíče typu, max DAILY_LIMIT nových dotazů denně, max IP_LIMIT za hodinu z jedné IP.
"""
import json, os, re, time, threading
from datetime import datetime, timezone

import functions_framework
import requests
from google.cloud import firestore

BASE = 'https://adrspares.ricambio.net/site/pagece5.wplus'
Q = '&LN=2&CEPV=ADR001&CELN=1&CEME=2'
LOGIN_URL = BASE + '?ID_COUNT=ce_5_login' + Q
SEARCH_URL = BASE + '?ID_COUNT=ce_5_matricola' + Q
DATA_URL = 'https://storage.googleapis.com/adr-fimas-katalog/data.json'
DETAILS_URL = 'https://storage.googleapis.com/adr-fimas-katalog/adr-details.json'   # od přechodu na vseproagro.cz (dříve hosting)
DETAILS_URL_OLD = 'https://adr-fimas.web.app/adr-details.json'
UA = 'Mozilla/5.0 (FIMAS adrparts.cz katalog)'

DAILY_LIMIT = int(os.environ.get('DAILY_LIMIT', '150'))
IP_LIMIT = int(os.environ.get('IP_LIMIT', '20'))
INDEX_TTL = 6 * 3600
CACHE_DAYS = 120
ALLOWED_ORIGINS = {'https://adrparts.cz', 'https://www.adrparts.cz', 'https://adr-fimas.web.app',
                   'https://vseproagro.cz', 'https://www.vseproagro.cz'}

CODE_RE = re.compile(r'^[A-Z0-9]{8,20}$')
KEY_RE = re.compile(r'^[A-Z0-9]{4,8}$')

_db = None
_lock = threading.Lock()
_session = {'s': None}
_index = {'at': 0, 'prods': {}}
_ip_hits = {}
_last_query = {'t': 0.0}


def db():
    global _db
    if _db is None:
        _db = firestore.Client()
    return _db


def _headers(origin):
    h = {'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Vary': 'Origin'}
    h['Access-Control-Allow-Origin'] = origin if origin in ALLOWED_ORIGINS else 'https://adrparts.cz'
    h['Access-Control-Allow-Methods'] = 'GET, OPTIONS'
    h['Access-Control-Max-Age'] = '3600'
    return h


# ---------- portál ADR ----------
def _logged_out(html):
    return 'CE_5_LOGIN_CATALOGUE' in html


def _login():
    user, pwd = os.environ.get('ADR_LOGIN', '').strip(), os.environ.get('ADR_PASSWORD', '').strip()
    if not user or not pwd:
        raise RuntimeError('chybí přihlašovací údaje (Secret Manager adr-portal-login / adr-portal-password)')
    s = requests.Session()
    s.headers.update({'User-Agent': UA, 'Referer': LOGIN_URL, 'Origin': 'https://adrspares.ricambio.net'})
    # cookies, které v prohlížeči nastavuje skript portálu
    for k, v in (('_ADR001_screen_width', '1280'), ('_ADR001_screen_height', '900'), ('_cc_visited', '1')):
        s.cookies.set(k, v, domain='adrspares.ricambio.net', path='/')
    s.get(LOGIN_URL, timeout=20)
    r = s.post(LOGIN_URL, data={'CE_5_LOGIN_CATALOGUE': user, 'CE_5_PASSWORD_CATALOGUE': pwd,
                                'CE_5_SUBMIT_CATALOGUE': 'Login'}, timeout=20)
    if _logged_out(r.text) and _logged_out(s.get(LOGIN_URL, timeout=20).text):
        m = re.search(r'<title>([^<]*)</title>', r.text)
        msg = re.search(r'(?i)(password|username|login)[^<]{0,80}(errat|wrong|invalid|non valid|incorrect)[^<]{0,40}', r.text)
        print('login fail: status', r.status_code, 'url', r.url[-80:], 'title', m.group(1) if m else '',
              'cookies', sorted(s.cookies.keys()), 'msg', msg.group(0) if msg else '', 'login/pwd set', bool(user), bool(pwd))
        raise RuntimeError('přihlášení do portálu ADR se nezdařilo')
    _session['s'] = s
    return s


def _parse(html):
    m = re.search(r'<title>\s*([^<|]+?)\s*(?:\||</title>)', html)
    title = (m.group(1).strip() if m else '')
    parts = []
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', html, flags=re.S | re.I):
        v = re.search(r'name="DISTFastAddCode\d+"[^>]*value="([^"]*)"', row) or \
            re.search(r'value="([^"]*)"[^>]*name="DISTFastAddCode\d+"', row)
        if not v:
            continue
        bits = v.group(1).split('@')
        if len(bits) < 2 or not bits[1]:
            continue
        cells = [re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', c)).strip()
                 for c in re.findall(r'<td[^>]*>(.*?)</td>', row, flags=re.S | re.I)]
        cells = [c for c in cells if c]
        qty = cells[-1] if cells and re.match(r'^\d+$', cells[-1]) else '1'
        code = bits[1].strip().upper()
        ci = next((i for i, c in enumerate(cells) if c.upper() == code), -1)
        desc = cells[ci + 1] if 0 <= ci < len(cells) - 1 and not re.match(r'(?i)^on demand$|^\d+$', cells[ci + 1]) else ''
        parts.append([bits[0], code, qty, desc[:200]])
    if not parts:  # záloha: jen skrytá pole, bez řádků tabulky
        for v in re.findall(r'name="DISTFastAddCode\d+"[^>]*value="([^"]*)"', html):
            bits = v.split('@')
            if len(bits) >= 2 and bits[1]:
                parts.append([bits[0], bits[1].strip().upper(), '1', ''])
    if not parts or title.upper().startswith('A.D.R.'):
        return None
    return {'key': re.sub(r'[^A-Z0-9]', '', title.upper()), 'parts': parts}


def _portal_search(code):
    # šetrně: nejvýš jeden dotaz za 2 s z jedné instance
    wait = 2.0 - (time.time() - _last_query['t'])
    if wait > 0:
        time.sleep(wait)
    _last_query['t'] = time.time()
    s = _session['s'] or _login()
    for attempt in range(2):
        r = s.post(SEARCH_URL, data={'CE_5_MATRICOLAVALUE': code, 'CE_5_MATRICOLASAVE': 'OK'}, timeout=30)
        if _logged_out(r.text) and attempt == 0:
            s = _login()
            continue
        return _parse(r.text)
    return None


# ---------- naše zboží ----------
def _norm(s):
    return re.sub(r'\s+', ' ', str(s or '').upper())


def _load_index():
    if time.time() - _index['at'] < INDEX_TTL and _index['prods']:
        return _index['prods']
    data = requests.get(DATA_URL, timeout=30).json()
    det = {}
    for u in (DETAILS_URL, DETAILS_URL_OLD):
        try:
            det = requests.get(u, timeout=30).json().get('products', {})
            if det:
                break
        except Exception:
            det = {}
    prods = {}
    for p in data:
        dn = str(p.get('dn') or '')                       # nová data (vseproagro.cz) nesou d-číslo v poli dn
        if not dn:
            m = re.search(r'-d(\d+)\.htm', p.get('url') or '')
            if not m:
                continue
            dn = m.group(1)
        e = det.get(dn) or {}
        txt = ' '.join([p.get('name') or '', p.get('subtitle') or ''] + [str(x[1]) for x in e.get('p') or []] + [str(o) for o in e.get('o') or []])
        prods[dn] = (prods.get(dn, '') + ' ' + _norm(txt)).strip()
    _index.update(at=time.time(), prods=prods)
    return prods


def _find(prods, code):
    rx = re.compile(r'(?<![A-Z0-9])' + re.escape(code) + r'(?![A-Z0-9])')
    hits = [dn for dn, t in prods.items() if rx.search(t)]
    if not hits and len(code) >= 7:
        c = code.replace(' ', '')
        hits = [dn for dn, t in prods.items() if c in t.replace(' ', '')]
    return hits


def _match(parts):
    """parts: [pos, kód ADR, ks, popis]. Kód s pomlčkou a číslem (9RC22L1-10 = balení 10 ks na blistru)
    se páruje i podle části před pomlčkou."""
    prods = _load_index()
    matched, rest, seen = [], [], set()
    for p in parts:
        pos, code, qty = p[0], p[1], p[2]
        desc = p[3] if len(p) > 3 else ''
        hits = _find(prods, code)
        base = re.match(r'^(.{5,}?)-\d+$', code)
        if not hits and base:
            hits = _find(prods, base.group(1))
        if not hits:
            rest.append({'pos': pos, 'code': code, 'name': desc, 'qty': qty})
            continue
        for dn in hits[:3]:
            if dn not in seen:
                seen.add(dn)
                matched.append({'dn': dn, 'pos': pos})
    return matched, rest


# ---------- limity ----------
def _ip_ok(ip):
    now = time.time()
    hits = [t for t in _ip_hits.get(ip, []) if now - t < 3600]
    if len(hits) >= IP_LIMIT:
        return False
    hits.append(now)
    _ip_hits[ip] = hits
    return True


def _daily_ok():
    day = datetime.now(timezone.utc).strftime('%Y-%m-%d')
    ref = db().collection('adrMeta').document('daily-' + day)

    @firestore.transactional
    def inc(tx):
        snap = ref.get(transaction=tx)
        n = (snap.to_dict() or {}).get('n', 0) if snap.exists else 0
        if n >= DAILY_LIMIT:
            return False
        tx.set(ref, {'n': n + 1}, merge=True)
        return True
    return inc(db().transaction())


def _fresh(doc):
    at = doc.get('at')
    return at and (datetime.now(timezone.utc) - at).days < CACHE_DAYS


@functions_framework.http
def adr_lookup(request):
    origin = request.headers.get('Origin', '')
    h = _headers(origin)
    if request.method == 'OPTIONS':
        return ('', 204, h)
    code = re.sub(r'[\s\-./]', '', (request.args.get('code') or '')).upper()
    hint = re.sub(r'[^A-Z0-9]', '', (request.args.get('key') or '').upper())
    if not CODE_RE.match(code):
        return (json.dumps({'ok': False, 'error': 'neplatné číslo'}), 400, h)
    try:
        col_code, col_key = db().collection('adrCode'), db().collection('adrLookup')
        key, entry, cached = None, None, True
        c = col_code.document(code).get()
        if c.exists:
            cd = c.to_dict() or {}
            key = cd.get('key')
            if not key and cd.get('at') and (datetime.now(timezone.utc) - cd['at']).days < 7:
                return (json.dumps({'ok': True, 'found': False, 'cached': True}), 200, h)
        if not key and KEY_RE.match(hint):
            key = hint
        if key:
            k = col_key.document(key).get()
            if k.exists and _fresh(k.to_dict()) and (k.to_dict() or {}).get('v', 1) >= 2:
                entry = k.to_dict()
        if not entry:
            ip = (request.headers.get('X-Forwarded-For') or request.remote_addr or '').split(',')[0].strip()
            if not _ip_ok(ip):
                return (json.dumps({'ok': False, 'error': 'příliš mnoho dotazů, zkuste to později'}), 429, h)
            if not _daily_ok():
                return (json.dumps({'ok': False, 'error': 'denní limit dotazů vyčerpán'}), 429, h)
            with _lock:
                res = _portal_search(code)
            cached = False
            if not res:
                col_code.document(code).set({'key': None, 'at': firestore.SERVER_TIMESTAMP})
                return (json.dumps({'ok': True, 'found': False}), 200, h)
            key = res['key']
            entry = {'parts': [{'pos': p[0], 'code': p[1], 'qty': p[2], 'desc': p[3]} for p in res['parts']],
                     'at': datetime.now(timezone.utc), 'example': code, 'v': 2}
            col_key.document(key).set(entry)
            col_code.document(code).set({'key': key, 'at': firestore.SERVER_TIMESTAMP})
        elif not c.exists:
            col_code.document(code).set({'key': key, 'at': firestore.SERVER_TIMESTAMP})
        parts = [[p['pos'], p['code'], p.get('qty', '1'), p.get('desc', '')] for p in entry.get('parts', [])]
        matched, rest = _match(parts)
        return (json.dumps({'ok': True, 'found': True, 'key': key, 'matched': matched, 'other': len(rest), 'rest': rest,
                            'total': len(parts), 'cached': cached}), 200, h)
    except Exception as e:  # noqa
        print('adr-lookup error:', repr(e))
        return (json.dumps({'ok': False, 'error': 'katalog výrobce je teď nedostupný'}), 503, h)
