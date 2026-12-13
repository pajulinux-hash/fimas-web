"""Diagnostika přihlášení do portálu ADR (spouštět v Cloud Shellu, ~/adrparts-deploy):
  ADR_LOGIN="$(gcloud secrets versions access latest --secret=adr-portal-login)" \
  ADR_PASSWORD="$(gcloud secrets versions access latest --secret=adr-portal-password)" \
  python3 tools/adr_login_test.py A80QI6INN023
Nevypisuje přihlašovací údaje, jen průběh."""
import os, re, sys
import requests

BASE = 'https://adrspares.ricambio.net/site/pagece5.wplus'
Q = '&LN=2&CEPV=ADR001&CELN=1&CEME=2'
LOGIN_URL = BASE + '?ID_COUNT=ce_5_login' + Q
SEARCH_URL = BASE + '?ID_COUNT=ce_5_matricola' + Q
user, pwd = os.environ.get('ADR_LOGIN', ''), os.environ.get('ADR_PASSWORD', '')
print('údaje načteny:', bool(user), bool(pwd), '| login obsahuje mezeru/nový řádek:', user != user.strip(), '| heslo:', pwd != pwd.strip())
user, pwd = user.strip(), pwd.strip()
print('login: znaků', len(user), '| obsahuje @:', '@' in user, '| ne-ASCII znaky v loginu/hesle:', any(ord(c) > 127 for c in user), any(ord(c) > 127 for c in pwd))
s = requests.Session()
s.headers.update({'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'})
r0 = s.get(LOGIN_URL, timeout=20)
print('GET login', r0.status_code, 'formulář:', 'CE_5_LOGIN_CATALOGUE' in r0.text, 'charset:', r0.encoding,
      (re.search(r'(?i)charset=([\w-]+)', r0.text) or [None, '?'])[1])
print('cookies před:', {k: (v[:3] + '…' if v else '(prázdné)') for k, v in s.cookies.items() if 'USER' in k})
for k, v in (('_ADR001_screen_width', '1280'), ('_ADR001_screen_height', '900'), ('_cc_visited', '1')):
    s.cookies.set(k, v, domain='adrspares.ricambio.net', path='/')
r = s.post(LOGIN_URL, data={'CE_5_LOGIN_CATALOGUE': user, 'CE_5_PASSWORD_CATALOGUE': pwd, 'CE_5_SUBMIT_CATALOGUE': 'Login'},
           headers={'Referer': LOGIN_URL, 'Origin': 'https://adrspares.ricambio.net'}, timeout=20)
print('POST login', r.status_code, 'formulář stále:', 'CE_5_LOGIN_CATALOGUE' in r.text, 'historie:', [h.status_code for h in r.history])
print('cookies po:', {k: (v[:3] + '…' if v else '(prázdné)') for k, v in s.cookies.items() if 'USER' in k})
txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', re.sub(r'(?s)<(script|style)[^>]*>.*?</\1>', ' ', r.text)))
for m in re.finditer(r'(?i)(error|errat|wrong|invalid|non valid|incorrect|denied|scadut|expired|blocked)', txt):
    print('  hláška:', txt[max(0, m.start() - 60):m.end() + 60])
    break
r2 = s.get(LOGIN_URL, timeout=20)
print('GET login po přihlášení – formulář:', 'CE_5_LOGIN_CATALOGUE' in r2.text)
code = sys.argv[1] if len(sys.argv) > 1 else 'A80QI6INN023'
r3 = s.post(SEARCH_URL, data={'CE_5_MATRICOLAVALUE': code, 'CE_5_MATRICOLASAVE': 'OK'}, timeout=30)
t = re.search(r'<title>([^<]*)</title>', r3.text)
print('hledání', code, '→', r3.status_code, 'titulek:', t.group(1) if t else '', '| dílů:', len(re.findall(r'name="DISTFastAddCode\d+"', r3.text)),
      '| přesměrováno na login:', 'CE_5_LOGIN_CATALOGUE' in r3.text)
