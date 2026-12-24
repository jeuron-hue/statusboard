"""statusboard alive sender: sends E:\\rig-board\\alive\\*.json to the Rig tab.

What it does, in plain words:
- The rig's job runner keeps one small file per job in E:\\rig-board\\alive, queued jobs too,
  rewrites it every 5 minutes and removes it when the job ends or is cancelled. This file
  only reads them.
- It sends the whole set to the statusboard database when anything in it changes, and every
  5 minutes anyway, even when the set is empty. That steady send is how the page tells one
  dead job from a rig that has stopped sending.
- The database replaces its set each time, so a file the runner removed goes from the page.
- While the alive folder does not exist (the runner's side is not set up yet), it does nothing.
- A file caught half written is read once more; if it is still unreadable, the last good
  signal from it is sent again, so its time simply stops moving.
- It uses the same rig token as rig_push.py, and never stops the booking push: rig_push.py
  calls it after its own work, and every error here is caught and written to the log.

One file holds: project, job, state ("waiting" or "running"), ts (ISO time with offset) and an
optional progress text of up to 60 characters, such as "1 of 4 months".

Normal use: rig_push.py calls it every minute (at the end of rig_push.py).
Check by hand:  py rig_alive.py --verbose          (sends if due)
                py rig_alive.py --force --verbose  (sends now)
                py rig_alive.py --dry-run          (shows what it would send)

Only the Python standard library is used.
"""
import argparse
import datetime as _dt
import json
import os
import sys
import time
import urllib.error
import urllib.request

SUPABASE_URL = 'https://nnnnonspfljdkrxstslw.supabase.co'
PUBLISHABLE_KEY = 'sb_publishable_uvuGUpCgEIMgWzDSBwOi8Q_56z6Us-_'  # identifies the project, grants nothing alone
DEFAULT_ALIVE = r'E:\rig-board\alive'
HEARTBEAT_MIN = 5   # the page calls a signal lost after 12 minutes, so this must stay well under
AHEAD_MIN = 2       # a time further ahead of the rig's own clock than this is not believed
MAX_JOBS = 50       # the database refuses more
MAX_BYTES = 4096
STATES = ('waiting', 'running')


def home_dir():
    base = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'statusboard')


def log(home, msg, verbose):
    stamp = _dt.datetime.now().strftime('%d/%m/%y %H%M%S')
    line = f'{stamp} alive: {msg}'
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


def parse_ts(s):
    """ISO time with offset to an aware datetime, or None."""
    if not isinstance(s, str) or not s:
        return None
    try:
        t = _dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    except ValueError:
        return None
    return t if t.tzinfo else None


def clean(d, now):
    """One signal with only the agreed fields, or None if it is not usable."""
    if not isinstance(d, dict) or d.get('state') not in STATES:
        return None
    project, job, ts = d.get('project'), d.get('job'), parse_ts(d.get('ts'))
    if not isinstance(project, str) or not project or not isinstance(job, str) or not job or ts is None:
        return None
    if ts > now + _dt.timedelta(minutes=AHEAD_MIN):
        return None
    out = {'project': project[:40], 'job': job[:120], 'state': d['state'], 'ts': ts.isoformat()}
    if isinstance(d.get('progress'), str):
        text = ' '.join(''.join(c if c.isprintable() else ' ' for c in d['progress']).split())[:60].strip()
        if text:
            out['progress'] = text
    return out


def read_one(path, now):
    with open(path, 'rb') as f:
        raw = f.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        return None
    try:
        return clean(json.loads(raw.decode('utf-8-sig')), now)
    except (UnicodeDecodeError, ValueError):
        return None


def read_alive(folder, last, now, pause=0.2):
    """({file name: signal}, bad count) for every .json file. last is what the last run read."""
    out, bad = {}, 0
    for name in sorted(os.listdir(folder)):
        if not name.lower().endswith('.json'):
            continue
        path = os.path.join(folder, name)
        sig = None
        for attempt in (0, 1):
            try:
                sig = read_one(path, now)
            except FileNotFoundError:
                break  # removed while we looked: the job has ended
            except OSError:
                sig = None
            if sig:
                break
            if attempt == 0:
                time.sleep(pause)
        if sig is None and not os.path.exists(path):
            continue
        if sig is None:
            bad += 1
            sig = last.get(name)
        if isinstance(sig, dict):
            out[name] = sig
    return out, bad


def job_list(files):
    """The signals to send, newest first when there are more than the database takes."""
    jobs = sorted(files.values(), key=lambda s: parse_ts(s.get('ts')) or _dt.datetime.min.replace(tzinfo=_dt.timezone.utc), reverse=True)
    return jobs[:MAX_JOBS]


def due(state, files, now):
    last = parse_ts(state.get('sent_at'))
    if last is None or state.get('sent') != files:
        return True
    return not _dt.timedelta(0) <= now - last < _dt.timedelta(minutes=HEARTBEAT_MIN)


def send(token, jobs, timeout=10):
    body = json.dumps({'p_token': token, 'p_jobs': jobs}).encode('utf-8')
    req = urllib.request.Request(
        SUPABASE_URL + '/rest/v1/rpc/board_rig_alive_push_token', data=body, method='POST',
        headers={'apikey': PUBLISHABLE_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def load_state(path):
    try:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path, state):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(state, f)


def run(argv=None):
    """Send the alive set if due. Returns 0 sent or nothing to do, 1 skipped, 2+ failed."""
    ap = argparse.ArgumentParser(description='Send the rig alive signals to the statusboard Rig tab.', add_help=argv is not None)
    ap.add_argument('--alive', default=DEFAULT_ALIVE, help='folder of alive files')
    ap.add_argument('--home', default=home_dir(), help='folder for token, state and log')
    ap.add_argument('--force', action='store_true', help='send even if not due')
    ap.add_argument('--dry-run', action='store_true', help='show what would be sent, send nothing')
    ap.add_argument('--verbose', action='store_true', help='print to the console as well as the log')
    ap.add_argument('--init', action='store_true', help=argparse.SUPPRESS)
    a, _ = ap.parse_known_args(sys.argv[1:] if argv is None else argv)
    if a.init:
        return 1  # rig_push.py --init only makes the token
    if not os.path.isdir(a.alive):
        return 1  # the runner's side is not set up yet: nothing to do, and nothing to log every minute

    try:
        with open(os.path.join(a.home, 'rig-token.txt'), encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        log(a.home, 'no token; run rig_push.py --init first', a.verbose)
        return 2

    state_path = os.path.join(a.home, 'alive-push-state.json')
    state = load_state(state_path)
    last = state.get('sent') if isinstance(state.get('sent'), dict) else {}
    now = _dt.datetime.now(_dt.timezone.utc)
    try:
        files, bad = read_alive(a.alive, last, now)
    except OSError as e:
        return failed(a, state_path, state, f'cannot read {a.alive}: {e}', 3)
    jobs = job_list(files)
    if a.dry_run:
        print(json.dumps({'jobs': jobs, 'bad': bad}, indent=1))
        return 0
    if not (a.force or due(state, files, now)):
        return 0
    try:
        res = send(token, jobs)
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:300]
        return failed(a, state_path, state, f'push refused, HTTP {e.code}: {detail}', 4)
    except (urllib.error.URLError, OSError, ValueError) as e:
        return failed(a, state_path, state, f'push failed: {e}', 5)
    save_state(state_path, {'sent': files, 'sent_at': now.isoformat(), 'bad': bad})
    # It sends at least every 5 minutes, so only news goes in the log: the first send, a send
    # after a fault, a job that came or went, or a change in the count of unreadable files.
    if a.verbose or 'sent' not in state or state.get('fault') or set(files) != set(last) or bad != state.get('bad'):
        log(a.home, f'sent {len(jobs)} jobs ({bad} files unreadable): {json.dumps(res)}', a.verbose)
    return 0


def failed(a, state_path, state, msg, rc):
    """Log a fault once, not every minute, and leave the record of the last good send alone."""
    if a.verbose or state.get('fault') != msg:
        log(a.home, msg, a.verbose)
        save_state(state_path, dict(state, fault=msg))
    return rc


def run_safely():
    """For rig_push.py: never raise, so the booking push is never affected."""
    try:
        return run()
    except Exception as e:  # noqa: BLE001 - an alive fault must not stop the rig push
        try:
            log(home_dir(), f'unexpected error: {e!r}', False)
        except Exception:  # noqa: BLE001
            pass
        return 9


if __name__ == '__main__':
    sys.exit(run(sys.argv[1:]))
