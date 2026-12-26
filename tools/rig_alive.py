"""statusboard alive sender: sends E:\\rig-board\\alive\\*.json (jobs),
E:\\rig-board\\sessions\\*.json (Claude sessions) and E:\\rig-board\\workers\\*.json (who looks
for work) to the Rig tab.

What it does, in plain words:
- The rig's job runner keeps one small file per job in E:\\rig-board\\alive, queued jobs too,
  rewrites it every 5 minutes and removes it when the job ends or is cancelled. claude-rig
  keeps one file per Claude session in E:\\rig-board\\sessions the same way, and one file in
  E:\\rig-board\\workers that it rewrites each time it looks for work. This file only reads them.
- Before that it has rig_line.py (kept beside this file) clear old World Sim lines away, since
  nothing else on the rig does. Without rig_line.py that step is skipped.
- Jobs, sessions and workers are three sets, each with its own folder, database door and record
  of what was sent. A fault in one does not hold up the others.
- It sends a whole set to the statusboard database when anything in it changes, and every
  5 minutes anyway, even when the set is empty. That steady send is how the page tells one
  dead job from a rig that has stopped sending.
- The database replaces its set each time, so a file the runner removed goes from the page.
- While a folder does not exist (that side is not set up yet), it does nothing for that set.
- A file caught half written is read once more; if it is still unreadable, the last good
  signal from it is sent again, so its time simply stops moving.
- It uses the same rig token as rig_push.py, and never stops the booking push: rig_push.py
  calls it after its own work, and every error here is caught and written to the log.

A job file holds: project, job, state ("waiting" or "running"), ts (ISO time with offset) and an
optional progress text of up to 60 characters, such as "1 of 4 months".
A session file holds: project, session, step, state (queued, running, waiting_job, waiting_chat,
needs_gary, finished or failed), started, ts, ended (once finished or failed), progress,
waits_for (a job, or the chat and what is asked, or what Gary has to do), next (what Gary opens
next), worker (who does the work), since (when the baton last passed), start_by (queued only) and
signs (false when nothing rewrites ts every 5 minutes). Only project, session, state and ts are a must.
A worker file holds: project, worker, ts (when it last looked for work) and next_look.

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
DEFAULT_SESSIONS = r'E:\rig-board\sessions'
DEFAULT_WORKERS = r'E:\rig-board\workers'
HEARTBEAT_MIN = 5   # the page calls a signal lost after 12 minutes, so this must stay well under
AHEAD_MIN = 2       # a time further ahead of the rig's own clock than this is not believed
MAX_ROWS = 50       # the database refuses more in one set
MAX_BYTES = 8192
STATES = ('waiting', 'running')
ENDED = ('finished', 'failed')
SESSION_STATES = ('queued', 'running', 'waiting_job', 'waiting_chat', 'needs_gary') + ENDED


def home_dir():
    base = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'statusboard')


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


def parse_ts(s):
    """ISO time with offset to an aware datetime, or None."""
    if not isinstance(s, str) or not s:
        return None
    try:
        t = _dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    except ValueError:
        return None
    return t if t.tzinfo else None


def text(v, limit):
    """One line of printable text cut to length, or '' if there is none."""
    if not isinstance(v, str):
        return ''
    return ' '.join(''.join(c if c.isprintable() else ' ' for c in v).split())[:limit].strip()


def base(d, now, name, limit, states=None):
    """The fields every file must have (project, its own name, ts, and state where the set has
    states), or None."""
    if not isinstance(d, dict) or (states and d.get('state') not in states):
        return None
    project, own, ts = d.get('project'), d.get(name), parse_ts(d.get('ts'))
    if not isinstance(project, str) or not project or not isinstance(own, str) or not own or ts is None:
        return None
    if ts > now + _dt.timedelta(minutes=AHEAD_MIN):
        return None
    out = {'project': project[:40], name: own[:limit], 'ts': ts.isoformat()}
    if states:
        out['state'] = d['state']
    return out


def clean_job(d, now):
    """One job signal with only the agreed fields, or None if it is not usable."""
    out = base(d, now, 'job', 120, STATES)
    if out and text(d.get('progress'), 60):
        out['progress'] = text(d['progress'], 60)
    return out


def clean_session(d, now):
    """One session with only the agreed fields, or None if it is not usable. A bad time other
    than ts drops that field only, so the session still shows."""
    out = base(d, now, 'session', 60, SESSION_STATES)
    if not out:
        return None
    for k, limit in (('step', 60), ('progress', 60), ('waits_for', 120), ('next', 120), ('worker', 40)):
        if text(d.get(k), limit):
            out[k] = text(d[k], limit)
    for k in ('started', 'ended', 'since'):
        t = parse_ts(d.get(k))
        if t and t <= now + _dt.timedelta(minutes=AHEAD_MIN) and (k != 'ended' or d['state'] in ENDED):
            out[k] = t.isoformat()
    start_by = parse_ts(d.get('start_by'))
    if start_by and d['state'] == 'queued':
        out['start_by'] = start_by.isoformat()
    if d.get('signs') is False:
        out['signs'] = False
    return out


def clean_worker(d, now):
    """When one worker last looked for work, with only the agreed fields, or None."""
    out = base(d, now, 'worker', 40)
    next_look = parse_ts(d.get('next_look')) if out else None
    if next_look:
        out['next_look'] = next_look.isoformat()
    return out


# The three sets. arg is the command line option that holds the folder.
JOBS = {'word': 'jobs', 'log': 'alive', 'arg': 'alive', 'clean': clean_job,
        'rpc': 'board_rig_alive_push_token', 'param': 'p_jobs', 'state': 'alive-push-state.json'}
SESSIONS = {'word': 'sessions', 'log': 'sessions', 'arg': 'sessions', 'clean': clean_session,
            'rpc': 'board_rig_sessions_push_token', 'param': 'p_sessions', 'state': 'sessions-push-state.json'}
WORKERS = {'word': 'workers', 'log': 'workers', 'arg': 'workers', 'clean': clean_worker,
           'rpc': 'board_rig_workers_push_token', 'param': 'p_workers', 'state': 'workers-push-state.json'}
KINDS = (JOBS, SESSIONS, WORKERS)


def read_one(path, now, clean):
    with open(path, 'rb') as f:
        raw = f.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        return None
    try:
        return clean(json.loads(raw.decode('utf-8-sig')), now)
    except (UnicodeDecodeError, ValueError):
        return None


def read_folder(folder, last, now, clean, pause=0.2):
    """({file name: signal}, bad count) for every .json file. last is what the last run read."""
    out, bad = {}, 0
    for name in sorted(os.listdir(folder)):
        if not name.lower().endswith('.json'):
            continue
        path = os.path.join(folder, name)
        sig = None
        for attempt in (0, 1):
            try:
                sig = read_one(path, now, clean)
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


def rows(files):
    """What to send, newest first. When there are more than the database takes, ended sessions
    go first: one that waits on Gary stops signing, so its time alone would drop it."""
    out = sorted(files.values(), key=lambda s: parse_ts(s['ts']), reverse=True)
    return sorted(out, key=lambda s: s.get('state') in ENDED)[:MAX_ROWS]


def due(state, files, now):
    last = parse_ts(state.get('sent_at'))
    if last is None or state.get('sent') != files:
        return True
    return not _dt.timedelta(0) <= now - last < _dt.timedelta(minutes=HEARTBEAT_MIN)


def send(token, kind, items, timeout=10):
    body = json.dumps({'p_token': token, kind['param']: items}).encode('utf-8')
    req = urllib.request.Request(
        SUPABASE_URL + '/rest/v1/rpc/' + kind['rpc'], data=body, method='POST',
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


def run(argv=None, kinds=KINDS):
    """Send each set if due. Returns 0 sent or nothing to do, 1 skipped, 2+ failed."""
    ap = argparse.ArgumentParser(description='Send the rig job signals, Claude sessions and workers to the statusboard Rig tab.', add_help=argv is not None)
    ap.add_argument('--alive', default=DEFAULT_ALIVE, help='folder of job files')
    ap.add_argument('--sessions', default=DEFAULT_SESSIONS, help='folder of Claude session files')
    ap.add_argument('--workers', default=DEFAULT_WORKERS, help='folder of worker files')
    ap.add_argument('--home', default=home_dir(), help='folder for token, state and log')
    ap.add_argument('--force', action='store_true', help='send even if not due')
    ap.add_argument('--dry-run', action='store_true', help='show what would be sent, send nothing')
    ap.add_argument('--verbose', action='store_true', help='print to the console as well as the log')
    ap.add_argument('--init', action='store_true', help=argparse.SUPPRESS)
    a, _ = ap.parse_known_args(sys.argv[1:] if argv is None else argv)
    if a.init:
        return 1  # rig_push.py --init only makes the token
    codes = [run_kind(a, k) for k in kinds]
    faults = [c for c in codes if c > 1]
    return max(faults) if faults else min(codes)


def run_kind(a, kind):
    """Send one set if due. Same answers as run."""
    folder, word = getattr(a, kind['arg']), kind['word']
    if not os.path.isdir(folder):
        return 1  # that side is not set up yet: nothing to do, and nothing to log every minute

    try:
        with open(os.path.join(a.home, 'rig-token.txt'), encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        log(a.home, f"{kind['log']}: no token; run rig_push.py --init first", a.verbose)
        return 2

    state_path = os.path.join(a.home, kind['state'])
    state = load_state(state_path)
    last = state.get('sent') if isinstance(state.get('sent'), dict) else {}
    now = _dt.datetime.now(_dt.timezone.utc)
    try:
        files, bad = read_folder(folder, last, now, kind['clean'])
    except OSError as e:
        return failed(a, kind, state_path, state, f'cannot read {folder}: {e}', 3)
    items = rows(files)
    if a.dry_run:
        print(json.dumps({word: items, 'bad': bad}, indent=1))
        return 0
    if not (a.force or due(state, files, now)):
        return 0
    try:
        res = send(token, kind, items)
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:300]
        return failed(a, kind, state_path, state, f'push refused, HTTP {e.code}: {detail}', 4)
    except (urllib.error.URLError, OSError, ValueError) as e:
        return failed(a, kind, state_path, state, f'push failed: {e}', 5)
    save_state(state_path, {'sent': files, 'sent_at': now.isoformat(), 'bad': bad})
    # It sends at least every 5 minutes, so only news goes in the log: the first send, a send
    # after a fault, a file that came or went, or a change in the count of unreadable files.
    if a.verbose or 'sent' not in state or state.get('fault') or set(files) != set(last) or bad != state.get('bad'):
        log(a.home, f"{kind['log']}: sent {len(items)} {word} ({bad} files unreadable): {json.dumps(res)}", a.verbose)
    return 0


def failed(a, kind, state_path, state, msg, rc):
    """Log a fault once, not every minute, and leave the record of the last good send alone."""
    if a.verbose or state.get('fault') != msg:
        log(a.home, f"{kind['log']}: {msg}", a.verbose)
        save_state(state_path, dict(state, fault=msg))
    return rc


def tidy_lines(folder=DEFAULT_SESSIONS):
    """Clear old World Sim lines away with rig_line.py, if it is here. Never raises."""
    try:
        import rig_line
        gone = rig_line.tidy(folder)
        if gone:
            log(home_dir(), f"sessions: cleared old lines: {', '.join(gone)}", False)
    except Exception:  # noqa: BLE001 - no rig_line.py yet, or a fault in it: the lines stay
        pass


def run_safely():
    """For rig_push.py: never raise, so the booking push is never affected, and never let a fault
    in one set keep the others from being sent."""
    code = 0
    tidy_lines()
    for kind in KINDS:
        try:
            code = max(code, run(None, (kind,)))
        except Exception as e:  # noqa: BLE001 - a fault here must not stop the rig push
            code = 9
            try:
                log(home_dir(), f"{kind['log']}: unexpected error: {e!r}", False)
            except Exception:  # noqa: BLE001
                pass
    return code


if __name__ == '__main__':
    sys.exit(run(sys.argv[1:]))
