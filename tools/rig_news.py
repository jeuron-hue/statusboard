"""statusboard news sender: sends E:\\rig-board\\news.json to the News tab.

What it does, in plain words:
- The rig news feeder writes news.json each morning (about 0707 hrs). This file only reads it.
- It sends the file to the statusboard database when its contents change, using the same
  rig token as rig_push.py. The token can only add rig lines and news rows.
- The first run always sends: with no saved record of what was sent, it counts as changed.
  So a news.json written before this file reached the rig still gets to the board.
- If a send fails, the next run tries again (the record is only saved after a good send).
- It never stops the booking push: rig_push.py calls run() after its own work, and every
  error here is caught and written to the log.

Normal use: rig_push.py calls it every minute (two lines at the end of rig_push.py).
Check by hand:  py rig_news.py --verbose          (sends if changed)
                py rig_news.py --force --verbose  (sends now)
                py rig_news.py --dry-run          (shows what it would send)

Only the Python standard library is used.
"""
import argparse
import datetime as _dt
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request

SUPABASE_URL = 'https://nnnnonspfljdkrxstslw.supabase.co'
PUBLISHABLE_KEY = 'sb_publishable_uvuGUpCgEIMgWzDSBwOi8Q_56z6Us-_'  # identifies the project, grants nothing alone
DEFAULT_NEWS = r'E:\rig-board\news.json'
MAX_BYTES = 512 * 1024  # the database refuses anything bigger
STATE_VERSION = 1


def home_dir():
    base = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'statusboard')


def log(home, msg, verbose):
    stamp = _dt.datetime.now().strftime('%d/%m/%y %H%M%S')
    line = f'{stamp} news: {msg}'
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


def read_news(path):
    """(news dict, raw bytes) or raises ValueError with a plain reason."""
    with open(path, 'rb') as f:
        raw = f.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError('news.json is over 512 KB')
    try:
        news = json.loads(raw.decode('utf-8-sig'))
    except (UnicodeDecodeError, ValueError):
        raise ValueError('news.json is not valid JSON (maybe being written)')
    if not isinstance(news, dict):
        raise ValueError('news.json is not a JSON object')
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', str(news.get('run_date', ''))):
        raise ValueError('news.json has no run_date like 2026-12-20')
    return news, raw


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def needs_send(state, sha):
    """Send when nothing has been sent yet, the record is from another version, or the file changed."""
    return not isinstance(state, dict) or state.get('v') != STATE_VERSION or state.get('sha256') != sha


def send(token, news, mtime_iso, timeout=20):
    body = json.dumps({'p_token': token, 'p_news': news, 'p_file_mtime': mtime_iso}).encode('utf-8')
    req = urllib.request.Request(
        SUPABASE_URL + '/rest/v1/rpc/board_news_push_token', data=body, method='POST',
        headers={'apikey': PUBLISHABLE_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def load_state(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def run(argv=None):
    """Send news.json if it changed. Returns 0 sent or nothing to do, 1 skipped, 2+ failed."""
    ap = argparse.ArgumentParser(description='Send the rig news file to the statusboard News tab.', add_help=argv is not None)
    ap.add_argument('--news', default=DEFAULT_NEWS, help='path to news.json')
    ap.add_argument('--home', default=home_dir(), help='folder for token, state and log')
    ap.add_argument('--force', action='store_true', help='send even if nothing changed')
    ap.add_argument('--dry-run', action='store_true', help='show what would be sent, send nothing')
    ap.add_argument('--verbose', action='store_true', help='print to the console as well as the log')
    ap.add_argument('--init', action='store_true', help=argparse.SUPPRESS)
    a, _ = ap.parse_known_args(sys.argv[1:] if argv is None else argv)
    if a.init:
        return 1  # rig_push.py --init only makes the token
    if not os.path.exists(a.news):
        return 1  # no news yet: nothing to do, and nothing to log every minute

    try:
        with open(os.path.join(a.home, 'rig-token.txt'), encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        log(a.home, 'no token; run rig_push.py --init first', a.verbose)
        return 2

    state_path = os.path.join(a.home, 'news-push-state.json')
    try:
        mtime = os.stat(a.news).st_mtime
        news, raw = read_news(a.news)
    except (OSError, ValueError) as e:
        log(a.home, f'cannot use {a.news}: {e}', a.verbose)
        return 3
    sha = digest(raw)
    if not (a.force or needs_send(load_state(state_path), sha)):
        return 0
    mtime_iso = _dt.datetime.fromtimestamp(mtime, _dt.timezone.utc).isoformat()
    if a.dry_run:
        print(json.dumps({'run_date': news.get('run_date'), 'bytes': len(raw), 'sites': len(news.get('sites') or []), 'file_mtime': mtime_iso}, indent=1))
        return 0
    try:
        res = send(token, news, mtime_iso)
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:300]
        log(a.home, f'push refused, HTTP {e.code}: {detail}', a.verbose)
        return 4
    except (urllib.error.URLError, OSError, ValueError) as e:
        log(a.home, f'push failed: {e}', a.verbose)
        return 5
    os.makedirs(a.home, exist_ok=True)
    with open(state_path, 'w', encoding='utf-8') as f:
        json.dump({'v': STATE_VERSION, 'sha256': sha, 'run_date': news.get('run_date'), 'sent_at': _dt.datetime.now(_dt.timezone.utc).isoformat()}, f)
    log(a.home, f'sent run_date {news.get("run_date")} ({len(raw)} bytes): {json.dumps(res)}', a.verbose)
    return 0


def run_safely():
    """For rig_push.py: never raise, so the booking push is never affected."""
    try:
        return run()
    except Exception as e:  # noqa: BLE001 - a news fault must not stop the rig push
        try:
            log(home_dir(), f'unexpected error: {e!r}', False)
        except Exception:  # noqa: BLE001
            pass
        return 9


if __name__ == '__main__':
    sys.exit(run(sys.argv[1:]))
