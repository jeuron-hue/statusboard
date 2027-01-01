"""statusboard rig writer: sends E:\\rig-board\\claims.jsonl to the Rig tab.

What it does, in plain words:
- Reads the rig booking file (claims.jsonl) and only reads it: it never writes to it.
- Picks the lines the Rig tab needs: everything from the last 9 days, plus every line of a
  booking that has not ended yet. At most 2000 lines.
- A job's end line keeps its exit code (rc), so the Rig tab can say Failed instead of Done.
- Sends them to the statusboard database with a one-purpose token. The database keeps only
  the token's fingerprint, and the token can do nothing but add rig lines.
- Sends only when the file has changed, and once every 30 minutes anyway, so the app can
  tell the rig is still checking in.
- Keeps its token, its state and a short log in %LOCALAPPDATA%\\statusboard (this account
  only, outside any shared or git folder).

First time on the rig:  py rig_push.py --init     (makes the token, prints its fingerprint)
Every minute:           pyw rig_push.py           (Task Scheduler; pyw shows no window)
Check by hand:          py rig_push.py --force --verbose

Alive signals: after the booking push, the same run hands over to rig_alive.py (kept beside this
file), which sends the job signals in E:\\rig-board\\alive and the Claude sessions in
E:\\rig-board\\sessions to the Rig tab.

News: after that, the same run hands over to rig_news.py (kept beside this file),
which sends E:\\rig-board\\news.json to the News tab when it changes.

The local model's sessions: last of all, the run hands over to rig_llm.py (kept beside this file),
which sends the files in E:\\rig-board\\llm-sessions to the LLM tab. It comes last and has a time
limit of its own, so it can hold up none of the others. A missing or broken rig_alive.py,
rig_news.py or rig_llm.py, or any fault in them, never stops the booking push.

Only the Python standard library is used.
"""
import argparse
import datetime as _dt
import hashlib
import json
import os
import secrets
import shutil
import sys
import urllib.error
import urllib.request

SUPABASE_URL = 'https://nnnnonspfljdkrxstslw.supabase.co'
PUBLISHABLE_KEY = 'sb_publishable_uvuGUpCgEIMgWzDSBwOi8Q_56z6Us-_'  # identifies the project, grants nothing alone
DEFAULT_CLAIMS = r'E:\rig-board\claims.jsonl'
KEEP_DAYS = 9
MAX_LINES = 2000
HEARTBEAT_MIN = 30
FIELDS = ('project', 'job', 'event', 'ts', 'planned_start', 'eta_end', 'holds', 'needs_gary', 'approved_ts', 'asked_ts', 'rc')
EVENTS = ('claim', 'start', 'end', 'cancel')


def home_dir():
    base = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'statusboard')


def parse_ts(s):
    """ISO time with offset (2026-12-15T15:21:30+08:00) to an aware datetime, or None."""
    if not isinstance(s, str) or not s:
        return None
    try:
        t = _dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    except ValueError:
        return None
    return t if t.tzinfo else None


def read_claims(path):
    """All well-formed claim lines, in file order. Bad lines are skipped and counted."""
    out, bad = [], 0
    with open(path, encoding='utf-8') as f:
        for raw in f:
            raw = raw.strip()
            if not raw:
                continue
            try:
                d = json.loads(raw)
            except ValueError:
                bad += 1
                continue
            if not isinstance(d, dict) or d.get('event') not in EVENTS or not d.get('project') or not d.get('job') or not parse_ts(d.get('ts')):
                bad += 1
                continue
            out.append({k: d[k] for k in FIELDS if k in d and d[k] is not None})
    return out, bad


def pick(lines, now):
    """Lines from the last KEEP_DAYS days, plus every line of a booking still open."""
    last = {}
    for d in lines:
        last[(d['project'], d['job'])] = d['event']
    open_keys = {k for k, ev in last.items() if ev not in ('end', 'cancel')}
    cutoff = now - _dt.timedelta(days=KEEP_DAYS)
    keep = [d for d in lines if parse_ts(d['ts']) >= cutoff or (d['project'], d['job']) in open_keys]
    return keep[-MAX_LINES:]


def fingerprint(token):
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def load_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def log(home, msg, verbose):
    stamp = _dt.datetime.now().strftime('%d/%m/%y %H%M%S')
    line = f'{stamp} {msg}'
    if verbose:
        print(line)
    path = os.path.join(home, 'rig-push.log')
    try:
        try:
            with open(path, encoding='utf-8') as f:
                old = f.read().splitlines()[-499:]
        except OSError:
            old = []
        with open(path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(old + [line]) + '\n')
    except OSError:
        pass


def free_gb(drive):
    """Free space on a drive in GB (2**30 bytes, as Windows shows it), or None if it cannot be read."""
    try:
        return round(shutil.disk_usage(drive).free / 2 ** 30, 1)
    except OSError:
        return None


def send(token, lines, mtime_iso, timeout=20):
    """Each push also carries the free GB of D: and E: (Local LLM D219, 18/12/26). Until the database function
    takes p_free_d_gb and p_free_e_gb it answers 404 to them, and the same push goes again without them."""
    body = {'p_token': token, 'p_lines': lines, 'p_file_mtime': mtime_iso}
    try:
        return post(dict(body, p_free_d_gb=free_gb('D:\\'), p_free_e_gb=free_gb('E:\\')), timeout)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
    return post(body, timeout)


def post(fields, timeout):
    body = json.dumps(fields).encode('utf-8')
    req = urllib.request.Request(
        SUPABASE_URL + '/rest/v1/rpc/board_rig_push_token', data=body, method='POST',
        headers={'apikey': PUBLISHABLE_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def init(home):
    os.makedirs(home, exist_ok=True)
    path = os.path.join(home, 'rig-token.txt')
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            token = f.read().strip()
        print('A token already exists here. Its fingerprint (safe to share):')
    else:
        token = secrets.token_urlsafe(32)
        with open(path, 'x', encoding='utf-8') as f:
            f.write(token + '\n')
        print('Made a new token in ' + path + '. Its fingerprint (safe to share):')
    print(fingerprint(token))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Send the rig booking file to the statusboard Rig tab.')
    ap.add_argument('--init', action='store_true', help='make the token if missing and print its fingerprint')
    ap.add_argument('--claims', default=DEFAULT_CLAIMS, help='path to claims.jsonl')
    ap.add_argument('--home', default=home_dir(), help='folder for token, state and log')
    ap.add_argument('--force', action='store_true', help='send even if nothing changed')
    ap.add_argument('--dry-run', action='store_true', help='show what would be sent, send nothing')
    ap.add_argument('--verbose', action='store_true', help='print to the console as well as the log')
    a = ap.parse_args(argv)
    if a.init:
        return init(a.home)

    token_path = os.path.join(a.home, 'rig-token.txt')
    try:
        with open(token_path, encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        log(a.home, f'no token at {token_path}; run with --init first', True)
        return 2
    try:
        st = os.stat(a.claims)
    except OSError as e:
        log(a.home, f'cannot read {a.claims}: {e}', a.verbose)
        return 3

    now = _dt.datetime.now(_dt.timezone.utc)
    state_path = os.path.join(a.home, 'rig-push-state.json')
    state = load_json(state_path, {})
    changed = state.get('mtime_ns') != st.st_mtime_ns or state.get('size') != st.st_size
    last = parse_ts(state.get('sent_at'))
    due = last is None or now - last >= _dt.timedelta(minutes=HEARTBEAT_MIN)
    if not (changed or due or a.force):
        return 0

    lines, bad = read_claims(a.claims)
    chosen = pick(lines, now)
    mtime_iso = _dt.datetime.fromtimestamp(st.st_mtime, _dt.timezone.utc).isoformat()
    if a.dry_run:
        ends = [d for d in chosen if d['event'] == 'end']
        print(json.dumps({'lines': len(chosen), 'bad': bad, 'file_mtime': mtime_iso, 'ends': len(ends),
                          'ends_with_rc': sum('rc' in d for d in ends),
                          'failed': [f"{d['project']}/{d['job']} rc {d['rc']}" for d in ends if d.get('rc')]}, indent=1))
        return 0
    try:
        res = send(token, chosen, mtime_iso)
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:300]
        log(a.home, f'push refused, HTTP {e.code}: {detail}', a.verbose)
        return 4
    except (urllib.error.URLError, OSError, ValueError) as e:
        log(a.home, f'push failed: {e}', a.verbose)
        return 5
    state = {'mtime_ns': st.st_mtime_ns, 'size': st.st_size, 'sent_at': now.isoformat()}
    os.makedirs(a.home, exist_ok=True)
    with open(state_path, 'w', encoding='utf-8') as f:
        json.dump(state, f)
    log(a.home, f'sent {len(chosen)} lines ({bad} bad skipped): {json.dumps(res)}', a.verbose)
    return 0


if __name__ == '__main__':
    rc = main()
    # Alive signals (24/12/26), the News tab (19/12/26), then the local model's sessions (01/01/27).
    # None lets a fault touch the booking push or the ones before it.
    try:
        sys.dont_write_bytecode = True
        import rig_alive
        rig_alive.run_safely()
    except Exception:  # noqa: BLE001
        pass
    try:
        sys.dont_write_bytecode = True
        import rig_news
        rig_news.run_safely()
    except Exception:  # noqa: BLE001
        pass
    try:
        sys.dont_write_bytecode = True
        import rig_llm
        rig_llm.run_safely()
    except Exception:  # noqa: BLE001
        pass
    sys.exit(rc)
