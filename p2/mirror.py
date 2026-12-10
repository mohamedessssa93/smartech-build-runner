import json, os, hashlib, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
TOKEN = os.environ['CLOUDFLARE_API_TOKEN']; ACC = os.environ['CLOUDFLARE_ACCOUNT_ID']
PROJ = os.environ.get('PROJECT', 'smartech-academy-2'); OUT = os.environ.get('OUT', '/tmp/site')
API = 'https://api.cloudflare.com/client/v4'
UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
def req(url):
    r = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + TOKEN})
    with urllib.request.urlopen(r, timeout=120) as resp:
        return json.loads(resp.read().decode())
proj = req(f'{API}/accounts/{ACC}/pages/projects/{PROJ}')['result']
dep_id = proj['canonical_deployment']['id']
dep = req(f'{API}/accounts/{ACC}/pages/projects/{PROJ}/deployments/{dep_id}')['result']
manifest = dep['files']
base = 'https://%s.smartech-academy-2.pages.dev' % dep['short_id']
print('mirroring %s (%d files) from %s' % (dep_id, len(manifest), base))
def fetch(item):
    path, want = item
    dest = OUT + path
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    err = ''
    for attempt in range(3):
        try:
            r = urllib.request.Request(base + path, headers={'User-Agent': UA})
            with urllib.request.urlopen(r, timeout=60) as resp:
                blob = resp.read()
            got = hashlib.md5(blob).hexdigest()
            if got != want:
                return (path, 'hash', got)
            open(dest, 'wb').write(blob)
            return (path, 'ok', len(blob))
        except Exception as e:
            err = str(e)[:60]
    return (path, 'err:' + err, 0)
with ThreadPoolExecutor(max_workers=32) as ex:
    res = list(ex.map(fetch, manifest.items()))
bad = [r for r in res if r[1] != 'ok']
total = sum(r[2] for r in res if r[1] == 'ok')
print('downloaded %d/%d files, %d bytes (%.1f MB), mismatches/errors %d' % (len(res)-len(bad), len(res), total, total/1e6, len(bad)))
for b in bad[:10]: print('  BAD', b)
if bad: sys.exit('mirror incomplete: %d files failed — stopping, nothing deployed' % len(bad))
print('MIRROR OK: %d files, every md5 matches the live manifest' % len(res))
