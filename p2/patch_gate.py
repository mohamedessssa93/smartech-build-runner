"""patch_gate.py — يحدّث ملف واحد في مشروع Pages حي بدون ما يمسح أي ملف تاني.

الطريقة: بنجيب manifest النشر الحي كامل من Cloudflare، بنغيّر مدخل واحد بس
(الملف الجديد)، وبعدين بنعمل deployment بنفس الـmanifest. عدد الملفات قبل
وبعد لازم يكون واحد، وعدد المداخل المتغيّرة لازم يكون 1.
"""
import json, os, base64, hashlib, sys, uuid, urllib.request, urllib.error

TOKEN = os.environ['CLOUDFLARE_API_TOKEN']
ACC = os.environ['CLOUDFLARE_ACCOUNT_ID']
PROJ = os.environ.get('PROJECT', 'smartech-academy-2')
MODE = os.environ.get('MODE', 'dry')          # dry | preview | production
BRANCH = os.environ.get('BRANCH', 'gate-fix-preview')
TARGET_PATH = os.environ.get('TARGET_PATH', '/labs/ds-ai-course/gate.js')
LOCAL = os.environ.get('LOCAL_FILE', 'p2/gate_fixed.js')
API = 'https://api.cloudflare.com/client/v4'


def req(method, url, data=None, headers=None, raw=False):
    h = {'Authorization': 'Bearer ' + TOKEN}
    if headers:
        h.update(headers)
    body = data
    if data is not None and not raw:
        body = json.dumps(data).encode()
        h['Content-Type'] = 'application/json'
    r = urllib.request.Request(url, data=body, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=180) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:400]


st, proj = req('GET', f'{API}/accounts/{ACC}/pages/projects/{PROJ}')
if st != 200:
    sys.exit('project get failed: %s %s' % (st, proj))
prod_branch = proj['result'].get('production_branch') or 'main'
dep_id = proj['result']['canonical_deployment']['id']
st, dep = req('GET', f'{API}/accounts/{ACC}/pages/projects/{PROJ}/deployments/{dep_id}')
if st != 200:
    sys.exit('deployment get failed: %s %s' % (st, dep))
manifest = dep['result']['files']
blob = open(LOCAL, 'rb').read()
new_hash = hashlib.md5(blob).hexdigest()
old_hash = manifest.get(TARGET_PATH)
print('live deployment %s (%s files), target %s old=%s new=%s' % (dep_id, len(manifest), TARGET_PATH, old_hash, new_hash))

new_manifest = dict(manifest)
new_manifest[TARGET_PATH] = new_hash
changed = sum(1 for k in manifest if manifest[k] != new_manifest.get(k))
print('DRY RUN | project=%s | mode=%s | branch=%s | files_before=%d | files_after=%d | changed=%d | old=%s | new=%s'
      % (PROJ, MODE, BRANCH, len(manifest), len(new_manifest), changed, old_hash, new_hash))
assert len(new_manifest) == len(manifest) and changed == 1, 'manifest must change exactly one entry'
if MODE == 'dry':
    sys.exit(0)

st, tok = req('GET', f'{API}/accounts/{ACC}/pages/projects/{PROJ}/upload-token')
if st != 200:
    sys.exit('upload-token failed: %s %s' % (st, tok))
jwt = tok['result']['jwt']
st, up = req('POST', f'{API}/accounts/{ACC}/pages/assets/upload',
             [{'key': new_hash, 'value': base64.b64encode(blob).decode(),
               'metadata': {'contentType': 'text/javascript'}, 'base64': True}],
             {'Authorization': 'Bearer ' + jwt})
print('assets/upload ->', st, json.dumps(up)[:200] if st != 200 else 'ok')
if st != 200:
    sys.exit('asset upload failed')
st, uh = req('POST', f'{API}/accounts/{ACC}/pages/assets/upsert-hashes', {'hashes': [new_hash]},
             {'Authorization': 'Bearer ' + jwt})
print('upsert-hashes ->', st)
if st != 200:
    sys.exit('upsert failed')

branch = prod_branch if MODE == 'production' else BRANCH
bd = '----b' + uuid.uuid4().hex
parts = b''
for k, v in {'branch': branch, 'manifest': json.dumps(new_manifest)}.items():
    parts += ('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (bd, k, v)).encode()
parts += ('--%s--\r\n' % bd).encode()
r = urllib.request.Request(f'{API}/accounts/{ACC}/pages/projects/{PROJ}/deployments', data=parts, method='POST',
                           headers={'Authorization': 'Bearer ' + TOKEN,
                                    'Content-Type': 'multipart/form-data; boundary=%s' % bd})
try:
    with urllib.request.urlopen(r, timeout=300) as resp:
        res = json.loads(resp.read().decode())['result']
    print('DEPLOYED id=%s env=%s files=%d url=%s' % (res['id'], res['environment'], len(res.get('files') or {}), res.get('url')))
except urllib.error.HTTPError as e:
    sys.exit('deployment failed: %s %s' % (e.code, e.read().decode()[:300]))
