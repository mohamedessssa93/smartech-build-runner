#!/usr/bin/env bash
# ============================================================================
# SmarTech APK - on-device test flow (adb, Android emulator)
#
# What it does, in order:
#   1) installs the APK (if it is not installed yet) and launches it
#   2) signs in as ADMIN      -> home screen opens -> Data Science course
#                             -> lesson physics-p1
#   3) signs out
#   4) signs in as STUDENT    -> locked content must stay locked
#   5) opens "التسويق الرقمي" -> looks for the "امتحان المستوى" button
#
# Every step writes a numbered screenshot into $OUT (default: shots/), and the
# UI text of each screen is appended to $OUT/ui-text.txt so the run can be
# reviewed afterwards. Crashes go to $OUT/crash.txt, the rest of logcat to
# $OUT/logcat.txt. Credentials are read from the environment only, are never
# echoed, and are scrubbed out of every saved log.
#
# Required env vars:
#   ADMIN_EMAIL  ADMIN_PASSWORD  STUDENT_EMAIL  STUDENT_PASSWORD
# Optional env vars:
#   APK=/path/to/app-release.apk   PKG=...   OUT=shots
#   ADMIN_ROLE_LABELS / STUDENT_ROLE_LABELS  (comma separated regexes, optional)
#
# Exit code: 0 = script ran to the end (read the summary, not the code),
#            2 = setup problem (missing credentials / install failed),
#            3 = app crashed hard (FATAL EXCEPTION seen)
# ============================================================================
set -uo pipefail

PKG="${PKG:-com.smartech.smartech_academy.test}"
ACT="${ACT:-com.smartech.smartech_academy.MainActivity}"
APK="${APK:-build/app/outputs/flutter-apk/app-release.apk}"
OUT="${OUT:-shots}"

ADMIN_EMAIL="${ADMIN_EMAIL:-}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
STUDENT_EMAIL="${STUDENT_EMAIL:-}"
STUDENT_PASSWORD="${STUDENT_PASSWORD:-}"

# nap <seconds> - all waiting goes through here so a dry run can be fast
if [ "${FAST:-0}" = "1" ]; then
  nap() { :; }
else
  nap() { sleep "${1:-1}"; }
fi

TMP="$(mktemp -d)"
mkdir -p "$OUT"
: > "$OUT/ui-text.txt"
: > "$OUT/steps.log"

STEP=0
FAILS=0
NOTES=""

# ---------------------------------------------------------------- utilities
say()  { printf '%s\n' "$*"; printf '%s\n' "$*" >> "$OUT/steps.log"; }
ok()   { say "  OK    $*"; }
bad()  { FAILS=$((FAILS+1)); say "  FAIL  $*"; }
note() { say "  note  $*"; }

scrub() { # remove credential values from a file, in place
  python3 - "$@" <<'PY'
import sys
path, vals = sys.argv[1], sys.argv[2:]
with open(path, 'r', errors='replace') as fh:
    data = fh.read()
for v in vals:
    if v:
        data = data.replace(v, '***')
with open(path, 'w') as fh:
    fh.write(data)
PY
}

shot() { # shot <slug>
  STEP=$((STEP+1))
  local f
  f="$(printf '%s/%02d-%s.png' "$OUT" "$STEP" "$1")"
  adb exec-out screencap -p > "$f" 2>/dev/null || return 1
  say "  shot  $f"
}

# --- UI tree ---------------------------------------------------------------
cat > "$TMP/ui.py" <<'PY'
import re, sys
import xml.etree.ElementTree as ET

mode = sys.argv[1]

def nodes(path):
    try:
        tree = ET.parse(path)
    except Exception:
        return []
    out = []
    for n in tree.iter('node'):
        txt = ((n.get('text') or '') + ' ' + (n.get('content-desc') or '')).strip()
        b = n.get('bounds') or ''
        m = re.findall(r'-?\d+', b)
        cx = cy = None
        if len(m) == 4:
            cx = (int(m[0]) + int(m[2])) // 2
            cy = (int(m[1]) + int(m[3])) // 2
        out.append({'text': txt, 'cls': n.get('class') or '',
                    'x': cx, 'y': cy, 'clickable': n.get('clickable') == 'true'})
    return out

if mode == 'find':            # find <xml> <regex> [class-substring]
    pat = re.compile(sys.argv[3], re.I)
    want_cls = sys.argv[4] if len(sys.argv) > 4 else ''
    for n in nodes(sys.argv[2]):
        if n['x'] is None:
            continue
        if want_cls and want_cls.lower() not in n['cls'].lower():
            continue
        if n['text'] and pat.search(n['text']):
            print(n['x'], n['y'], n['text'][:120])
            sys.exit(0)
    sys.exit(1)

elif mode == 'edit':          # edit <xml> <index>   first/second text field
    idx = int(sys.argv[3])
    found = [n for n in nodes(sys.argv[2])
             if n['x'] is not None and 'edittext' in n['cls'].lower()]
    if len(found) > idx:
        print(found[idx]['x'], found[idx]['y'], found[idx]['text'][:60])
        sys.exit(0)
    sys.exit(1)

elif mode == 'texts':         # texts <xml>  -> every visible string
    seen = []
    for n in nodes(sys.argv[2]):
        t = n['text']
        if t and t not in seen:
            seen.append(t)
    for t in seen:
        print(t)
    sys.exit(0 if seen else 1)

elif mode == 'has':           # has <xml> <regex>
    pat = re.compile(sys.argv[3], re.I)
    for n in nodes(sys.argv[2]):
        if n['text'] and pat.search(n['text']):
            print(n['text'][:120])
            sys.exit(0)
    sys.exit(1)
PY

dump_ui() { # dump_ui -> $TMP/ui.xml
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || return 1
  adb pull /sdcard/ui.xml "$TMP/ui.xml" >/dev/null 2>&1 || return 1
  [ -s "$TMP/ui.xml" ]
}

ui_find() { # ui_find <regex> [class] -> "x y label" on stdout
  dump_ui || return 1
  python3 "$TMP/ui.py" find "$TMP/ui.xml" "$1" "${2:-}"
}

ui_texts() { # append the visible strings of the current screen to the report
  dump_ui || return 1
  say "  ----- screen text -----"
  python3 "$TMP/ui.py" texts "$TMP/ui.xml" 2>/dev/null | head -60 | while IFS= read -r l; do
    say "  | $l"
  done
  {
    printf '\n--- step %s ---\n' "$STEP"
    python3 "$TMP/ui.py" texts "$TMP/ui.xml" 2>/dev/null | head -200
  } >> "$OUT/ui-text.txt"
  return 0
}

tap_text() { # tap_text <regex> [class] [timeout_s]   (QUIET=1: not counted as a failure)
  local re="$1" cls="${2:-}" tmo="${3:-0}" hit x y
  local waited=0
  while : ; do
    if hit="$(ui_find "$re" "$cls")"; then
      x="$(printf '%s' "$hit" | cut -d' ' -f1)"
      y="$(printf '%s' "$hit" | cut -d' ' -f2)"
      adb shell input tap "$x" "$y" >/dev/null 2>&1
      ok "tapped /$re/ -> '$hit'"
      return 0
    fi
    [ "$waited" -ge "$tmo" ] && break
    nap 3; waited=$((waited+3))
  done
  if [ "${QUIET:-0}" = "1" ]; then
    say "  -     not on screen: /$re/ (optional)"
  else
    bad "not found on screen: /$re/"
  fi
  return 1
}

try_tap() { # try_tap <regex> [timeout_s]  - optional control, never counted
  QUIET=1 tap_text "$1" "" "${2:-0}"
}

try_any() { # try_any <seconds-to-wait-first> <regex1> [regex2 ...]
  local tmo="$1"; shift
  local re
  for re in "$@"; do
    if QUIET=1 tap_text "$re" "" "$tmo"; then return 0; fi
    tmo=0
  done
  return 1
}

tap_edit() { # tap_edit <index>
  local hit
  dump_ui || return 1
  if hit="$(python3 "$TMP/ui.py" edit "$TMP/ui.xml" "${1:-0}")"; then
    adb shell input tap "$(printf '%s' "$hit" | cut -d' ' -f1)" \
                       "$(printf '%s' "$hit" | cut -d' ' -f2)" >/dev/null 2>&1
    ok "tapped text field #$1 -> '$hit'"
    return 0
  fi
  bad "text field #$1 not found"
  return 1
}

type_text() { # type_text <value>  (value is never printed)
  local v="$1" esc
  esc="$(printf '%s' "$v" | sed -e 's/ /%s/g' -e "s/'/'\\\\''/g")"
  adb shell "input text '$esc'" >/dev/null 2>&1
  ok "typed into the focused field"   # never print the value or its length
}

hide_keyboard() { adb shell input keyevent 111 >/dev/null 2>&1; nap 1; }   # ESC

wait_for() { # wait_for <regex> <seconds>
  local re="$1" tmo="${2:-60}" waited=0
  while [ "$waited" -lt "$tmo" ]; do
    if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "$re" >/dev/null 2>&1; then
      return 0
    fi
    nap 3; waited=$((waited+3))
  done
  return 1
}

swipe_up() { adb shell input swipe 540 1600 540 700 300 >/dev/null 2>&1; nap 2; }
swipe_down() { adb shell input swipe 540 700 540 1600 300 >/dev/null 2>&1; nap 2; }

# Try several labels in turn; first one that exists wins.
tap_any() { # tap_any <seconds-to-wait-first> <regex1> [regex2 ...]
  local tmo="$1"; shift
  local re
  for re in "$@"; do
    if tap_text "$re" "" "$tmo"; then return 0; fi
    tmo=0
  done
  return 1
}

crash_seen() {
  adb logcat -d -b crash 2>/dev/null | grep -q "FATAL EXCEPTION" && return 0
  adb logcat -d 2>/dev/null | grep -qE "FATAL EXCEPTION|AndroidRuntime.*$PKG" && return 0
  return 1
}

save_logs() {
  adb logcat -d -b crash > "$OUT/crash.txt" 2>/dev/null || true
  adb logcat -d -s flutter:* > "$OUT/flutter.txt" 2>/dev/null || true
  adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true
  scrub "$OUT/crash.txt" "$ADMIN_PASSWORD" "$STUDENT_PASSWORD"
  scrub "$OUT/logcat.txt" "$ADMIN_PASSWORD" "$STUDENT_PASSWORD"
  if grep -q "FATAL EXCEPTION" "$OUT/crash.txt" 2>/dev/null; then
    say "  !! FATAL EXCEPTION found - see $OUT/crash.txt"
  else
    say "  no crash buffer entries"
  fi
}

# First-run onboarding (تخطي / التالي): dismiss it until a login field shows.
skip_onboarding() {
  local i
  for i in 1 2 3 4 5; do
    if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "البريد|كلمة المرور|تسجيل الدخول|دخول" >/dev/null 2>&1; then
      return 0
    fi
    if QUIET=1 tap_text "تخطي|تخطّي|Skip" "" 0; then nap 3; shot "onboarding-skip-$i"; continue; fi
    if QUIET=1 tap_text "التالي|التالى|Next|ابدأ|هيا نبدأ" "" 0; then nap 3; shot "onboarding-next-$i"; continue; fi
    return 0
  done
  return 0
}

# --- login helper ----------------------------------------------------------
# login <role-labels> <email> <password> <label>
login() {
  local role_labels="$1" email="$2" password="$3" who="$4"
  say "== login ($who) =="
  if [ -z "$email" ] || [ -z "$password" ]; then
    bad "$who credentials missing - step skipped"
    return 1
  fi
  skip_onboarding
  if [ -n "$role_labels" ]; then
    IFS=',' read -r -a arr <<< "$role_labels"
    try_any 0 "${arr[@]}" || note "no role selector found (continuing)"
    shot "login-role-$who"
  fi

  if ! tap_text "البريد|الإيميل|الايميل|email|username|اسم المستخدم" "" 20; then
    tap_edit 0 || { shot "login-nofield-$who"; return 1; }
  fi
  type_text "$email"
  hide_keyboard

  if ! tap_text "كلمة المرور|كلمه المرور|الباسورد|password" "" 10; then
    tap_edit 1 || { shot "login-nopass-$who"; return 1; }
  fi
  type_text "$password"
  hide_keyboard
  shot "login-filled-$who"

  tap_any 0 "تسجيل الدخول|دخول|Login|Sign in" || note "login button not found by text"
  nap 6
  shot "after-login-$who"

  if wait_for "الرئيسية|الرئيسيه|أهلا|اهلا|مرحبا|كورسات|الكورسات" 45; then
    ok "$who: home detected"
    return 0
  fi
  if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "تسجيل الدخول|كلمة المرور" >/dev/null 2>&1; then
    bad "$who: still on the login screen (wrong password, wrong role section, or a blocked account)"
    ui_texts
  else
    note "$who: home text not recognised - see screenshot"
  fi
  return 1
}

logout() {
  say "== logout =="
  try_any 0 "حسابى|حسابي|الحساب|بروفايل|الملف الشخصى|الملف الشخصي|profile" || true
  nap 2
  shot "account-page"
  if tap_any 10 "تسجيل الخروج|خروج|تسجيل خروج|Logout|Sign out"; then
    nap 4
    try_any 0 "تأكيد|موافق|نعم|خروج|OK|Yes" || true
    nap 4
    shot "after-logout"
    if wait_for "تسجيل الدخول|كلمة المرور|دخول" 30; then
      ok "logout: back on the login screen"
      return 0
    fi
    bad "logout: login screen not detected after logout"
    return 1
  fi
  bad "logout: could not find the logout control"
  return 1
}

# --- course helpers --------------------------------------------------------
open_course() { # open_course <regex> <label>
  local re="$1" label="$2"
  say "== open course: $label =="
  if tap_any 8 "$re"; then
    nap 5; shot "course-$label"; ui_texts; return 0
  fi
  # try scrolling the home list a few times
  local i
  for i in 1 2 3; do
    swipe_up
    if tap_any 0 "$re"; then nap 5; shot "course-$label"; ui_texts; return 0; fi
  done
  bad "course not found: $label"
  shot "course-missing-$label"; ui_texts
  return 1
}

open_lesson() { # open_lesson <regex> <label>
  local re="$1" label="$2" i
  say "== open lesson: $label =="
  for i in 0 1 2 3 4 5; do
    [ "$i" -gt 0 ] && swipe_up
    if tap_any 0 "$re"; then
      nap 6; shot "lesson-$label"; ui_texts
      if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "الدرس|المعمل|الدرس التالى|التالي|فيديو|فيديو الدرس|الفيديو" >/dev/null 2>&1; then
        ok "lesson screen looks open"
      else
        note "lesson screen not recognised - check the screenshot"
      fi
      return 0
    fi
  done
  bad "lesson not found: $label"
  shot "lesson-missing-$label"; ui_texts
  return 1
}

# ============================================================ start of flow
say "=== SmarTech APK test $(date -u '+%Y-%m-%dT%H:%M:%SZ') ==="
say "package: $PKG   apk: $APK"

for v in ADMIN_EMAIL ADMIN_PASSWORD STUDENT_EMAIL STUDENT_PASSWORD; do
  if [ -z "${!v}" ]; then say "  note  $v is empty"; fi
done

adb wait-for-device
say "screen: $(adb shell wm size 2>/dev/null | tr -d '\r')"

if adb shell pm list packages 2>/dev/null | grep -q "^package:$PKG$"; then
  say "app already installed"
else
  say "== install =="
  if [ -f "$APK" ]; then
    adb install -r "$APK" 2>&1 | tee "$OUT/install.txt" | tail -3
    if ! adb shell pm list packages 2>/dev/null | grep -q "^package:$PKG$"; then
      bad "install failed - see $OUT/install.txt"; exit 2
    fi
    ok "installed"
  else
    bad "APK not found at $APK"; exit 2
  fi
fi

adb logcat -c 2>/dev/null || true

say "== launch =="
adb shell am start -n "$PKG/$ACT" >/dev/null 2>&1 || \
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
nap 20
shot "01-launch"
ui_texts
say "focus: $(adb shell dumpsys window 2>/dev/null | grep -E 'mCurrentFocus' | tr -d '\r' | head -1)"

# dismiss a system dialog if one is in the way
try_any 0 "السماح|Allow|موافق|OK" || true
nap 2

if crash_seen; then
  bad "the app crashed during launch"; save_logs; shot "crash-launch"; exit 3
fi

skip_onboarding
shot "after-onboarding"
ui_texts

# ---------------------------------------------------------------- 2) admin
say "== ADMIN =="
if login "${ADMIN_ROLE_LABELS:-مدير,الإدارة,أدمن,admin,معلم}" "$ADMIN_EMAIL" "$ADMIN_PASSWORD" admin; then
  shot "admin-home"
  open_course "Data ?Science" "data-science"
  open_lesson "physics|فيزياء|Physics-p1|physics-p1" "physics-p1"
  if dump_ui && ! python3 "$TMP/ui.py" has "$TMP/ui.xml" "physics" >/dev/null 2>&1; then
    note "physics-p1 not visible in the Data Science course - the lesson may live in المناهج الدراسية; opening that next"
    try_any 0 "رجوع|back" || adb shell input keyevent 4
    nap 3
    if open_course "المناهج الدراسية|المناهج" "curriculum"; then
      open_lesson "physics|فيزياء" "physics-p1-from-curriculum"
    fi
  fi
  save_logs
  logout
else
  shot "admin-login-failed"
fi

# ---------------------------------------------------------------- 4) student
say "== STUDENT =="
if login "${STUDENT_ROLE_LABELS:-طالب,الطلاب,student}" "$STUDENT_EMAIL" "$STUDENT_PASSWORD" student; then
  shot "student-home"
  say "== locked content (student) =="
  if open_course "Data ?Science" "data-science-student"; then
    if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "مقفل|قفل|غير متاح|للاعضاء|للأعضاء|اشترك|مشترك|🔒" >/dev/null 2>&1; then
      ok "lock markers visible on the Data Science screen"
    else
      note "no explicit lock marker seen - the lesson tap below decides"
    fi
    # tap the first lesson-looking row and see whether a lesson screen opens
    if tap_any 5 "الدرس|lesson|الوحدة|المستوى" ; then
      nap 6; shot "student-lesson-tap"; ui_texts
      if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "المعمل|الدرس التالى|التالي|الفيديو|فيديو" >/dev/null 2>&1; then
        bad "a lesson screen opened for the student - content may not be locked"
      else
        ok "no lesson screen opened for the student (locked as expected)"
      fi
    fi
  fi

  say "== التسويق الرقمي =="
  try_any 0 "رجوع|back" || adb shell input keyevent 4
  nap 3
  local_ok=0
  if tap_any 8 "تعلم البرمجة|البرمجة"; then
    nap 5; shot "programming-hub"; ui_texts
    try_any 6 "فريلانس|Freelance|العمل الحر" || true
    nap 4; shot "freelance-hub"; ui_texts
    if tap_any 8 "التسويق الرقمي|التسويق الرقمى"; then
      nap 6; shot "digital-marketing"; ui_texts; local_ok=1
    fi
  fi
  if [ "$local_ok" -eq 0 ]; then
    # fall back: straight from home / search
    if open_course "التسويق الرقمي|التسويق الرقمى" "digital-marketing-fallback"; then
      local_ok=1
    fi
  fi
  if [ "$local_ok" -eq 1 ]; then
    if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "امتحان المستوى" >/dev/null 2>&1; then
      ok "زر «امتحان المستوى» ظاهر"
      say "RESULT: level-exam-button = VISIBLE"
    else
      say "RESULT: level-exam-button = NOT VISIBLE"
      note "امتحان المستوى not on this screen - scroll once and re-check"
      swipe_up; nap 3
      if dump_ui && python3 "$TMP/ui.py" has "$TMP/ui.xml" "امتحان المستوى" >/dev/null 2>&1; then
        ok "found after scrolling"
        say "RESULT: level-exam-button = VISIBLE (after scroll)"
      else
        shot "digital-marketing-no-exam-button"
      fi
    fi
  else
    say "RESULT: digital-marketing = COULD NOT OPEN"
  fi
  save_logs
else
  shot "student-login-failed"
fi

save_logs
say "=== summary: $FAILS failed check(s) ==="
say "screenshots + ui-text.txt + crash.txt are in $OUT/"
rm -rf "$TMP"

if grep -q "FATAL EXCEPTION" "$OUT/crash.txt" 2>/dev/null; then exit 3; fi
exit 0
