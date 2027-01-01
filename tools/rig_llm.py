"""statusboard LLM sender: sends E:\\rig-board\\llm-sessions\\*.json (the local model's own
sessions, and its rails) to the Rig tab.

What it does, in plain words:
- Local LLM's page keeps one small file for each session of the model: a chat, a task, a work
  order or an image. It rewrites the file every 5 minutes while the session is open, also when it is
  idle, and removes it 8 days after the end. This file only reads them.
- It sends the whole set to the statusboard database when anything in it changes, and every
  5 minutes anyway, even when the set is empty. That steady send is how the page tells one dead
  session from a list that no longer comes. The database replaces its set each time.
- While the folder does not exist (Local LLM's side is not installed yet), it does nothing.
- The files come from another program, so nothing in them is taken on trust. Only the fields below
  go on, each checked; the rest of a file is dropped, and a file that lacks a must is counted as
  not read, which the page says. A link in the folder is not followed.
- limits.json in the same folder is not a session: it says which of the model's rails are on. It is
  sent along, and shown when statusboard is open on the rig. Nothing here writes to it or to any
  other file in the folder.
- Counts and states only, never what a session is about. An id can't hold a space, and a progress
  text that looks like it names a file or a folder is dropped. That is a net under Local LLM's own
  promise not to write such things, not a replacement for it.
- Eric's sessions are left out until he agrees (LEFT_OUT), even if a file for one is there.
- It uses the same rig token as rig_push.py, and a few helpers of rig_alive.py, kept beside it.
  rig_push.py calls it last. A fault, or a run that takes too long, touches nothing else.

A session file holds:
  id             must   letters, digits, dot, hyphen and underscore, up to 60. No spaces.
  kind           must   chat, task, order or image
  status         must   queued, running, waiting, idle or ended
  who            must   Gary, Eric or Automatic
  start          must   ISO time with offset, as 2027-01-09T21:07:00+08:00. A queued one has none.
  last_seen      must   ISO time with offset, rewritten every 5 minutes until the end
  job            the name under which it booked the rig, exactly as in claims.jsonl (project localllm),
                 so that the page shows the two as one row. Up to 60 letters, digits, dots, hyphens
                 and underscores. Its newest booking, if it has had several; none before the first.
  until          while open: when it lets go of the rig, ISO time with offset, if that is known. For
                 an idle chat that is the last message plus quiet_min. A chat in use gives none while no
                 job waits behind it. Once one does, it is when the chat hands the rig over to it.
  quiet_min      chats only, while open: how many minutes after the last message it lets go, as he has
                 set it in Local LLM's page. A whole number, 1 to 1440.
  end            once ended, ISO time with offset
  how            once ended: done, loop, time, stopped, context full or error
  model          up to 60 characters
  device         Rig, Phone, Laptop, Eric's phone, Eric's laptop or Automatic
  progress       up to 60 characters, such as "3 of 9 steps"
Figures such as tokens, speed and calls stay in Local LLM's own page and are dropped here.

limits.json holds the rails:
  written        must   ISO time with offset, rewritten every 5 minutes while the page runs
  limits         must   a list, one entry for each rail:
    name         must   tool_calls, files_changed, files_trashed, text_read, time, loop_stop, same_call,
                        outside_images or private_answers
    on           must   true or false, for every kind of session at once
    since        ISO time with offset: when it was last switched
  always_on      one line of up to 200 characters on what can't be switched off, with no slash and no
                 file name in it, or it is dropped as progress is

Normal use: rig_push.py calls it every minute.
Check by hand:  py rig_llm.py --dry-run          (shows what it would send, sends nothing)
                py rig_llm.py --force --verbose  (sends now)

Only the Python standard library is used.
"""
import argparse
import datetime as _dt
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request

import rig_alive as ra

DEFAULT_FOLDER = r'E:\rig-board\llm-sessions'
RPC = 'board_llm_push_token'
STATE_FILE = 'llm-push-state.json'
MAX_ROWS = 300   # the database refuses more in one set
MAX_FILES = 600  # files read in one run, the newest ones
LIMIT_S = 25     # the whole run may take this long, so the next minute's push is never late
KINDS = ('chat', 'task', 'order', 'image')
STATUSES = ('queued', 'running', 'waiting', 'idle', 'ended')
HOW = ('done', 'loop', 'time', 'stopped', 'context full', 'error')
WHO = ('Gary', 'Eric', 'Automatic')
DEVICES = ('Rig', 'Phone', 'Laptop', "Eric's phone", "Eric's laptop", 'Automatic')
LIMITS_FILE = 'limits.json'  # kept beside the sessions, and not one of them
LIMITS = ('tool_calls', 'files_changed', 'files_trashed', 'text_read', 'time', 'loop_stop', 'same_call', 'outside_images', 'private_answers')
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,59}')
# A backslash, a slash next to anything but a number ("3/9" is a count), or a name with an ending.
NAMES_A_FILE = re.compile(r'\\|/[^\d\s]|[^\d\s]/|\w\.[A-Za-z]')
LEFT_OUT = 'left out'  # what clean answers for a session that is not to be sent or counted


def is_erics(d):
    return any(isinstance(d.get(k), str) and 'eric' in d[k].casefold() for k in ('who', 'device'))


def clean(d, now):
    """One session with only the agreed fields, LEFT_OUT, or None if it is not usable. A bad value
    in a field that is not a must drops that field only."""
    if not isinstance(d, dict):
        return None
    if is_erics(d):
        return LEFT_OUT
    soon = now + _dt.timedelta(minutes=ra.AHEAD_MIN)
    start, seen = ra.parse_ts(d.get('start')), ra.parse_ts(d.get('last_seen'))
    if not isinstance(d.get('id'), str) or not ID.fullmatch(d['id']):
        return None
    if d.get('kind') not in KINDS or d.get('status') not in STATUSES or d.get('who') not in WHO:
        return None
    if seen is None or seen > soon or (start is None and d['status'] != 'queued') or (start and start > soon):
        return None
    out = {k: d[k] for k in ('id', 'kind', 'status', 'who')}
    out['last_seen'] = seen.isoformat()
    if start:
        out['start'] = start.isoformat()
    if d['status'] == 'ended':
        end = ra.parse_ts(d.get('end'))
        if end and start <= end <= soon:
            out['end'] = end.isoformat()
        if d.get('how') in HOW:
            out['how'] = d['how']
    else:
        until = ra.parse_ts(d.get('until'))
        if until and (start is None or until > start):
            out['until'] = until.isoformat()
        quiet = d.get('quiet_min')
        if d['kind'] == 'chat' and type(quiet) is int and 1 <= quiet <= 1440:
            out['quiet_min'] = quiet
    if d.get('device') in DEVICES:
        out['device'] = d['device']
    if isinstance(d.get('job'), str) and ID.fullmatch(d['job']):
        out['job'] = d['job']
    model, progress = ra.text(d.get('model'), 60), ra.text(d.get('progress'), 60)
    if model and '\\' not in model:
        out['model'] = model
    if progress and not NAMES_A_FILE.search(ra.text(d['progress'], 1000)):
        out['progress'] = progress
    return out


def clean_limits(d, now):
    """limits.json with only the agreed fields, or None if it is not usable. An entry that does not
    say on or off is left out, and the page then says that it was not given. other counts the entries
    with a name that is not agreed, so a new rail is never missed in silence."""
    soon = now + _dt.timedelta(minutes=ra.AHEAD_MIN)
    written = ra.parse_ts(d.get('written')) if isinstance(d, dict) else None
    if written is None or written > soon or not isinstance(d.get('limits'), list):
        return None
    out, other = {}, 0
    for e in d['limits']:
        if not isinstance(e, dict) or e.get('name') not in LIMITS:
            other += 1
            continue
        if type(e.get('on')) is not bool:
            continue
        one = {'name': e['name'], 'on': e['on']}
        since = ra.parse_ts(e.get('since'))
        if since and since <= soon:
            one['since'] = since.isoformat()
        out[one['name']] = one
    res = {'written': written.isoformat(), 'limits': [out[n] for n in LIMITS if n in out]}
    line = ra.text(d.get('always_on'), 1000)
    if line and not NAMES_A_FILE.search(line):
        res['always_on'] = line[:200].strip()
    if other:
        res['other'] = other
    return res


def read_limits(folder, last, now, pause=0.2):
    """(the limits or None, 1 if the file is there but could not be read else 0). Unreadable, the last
    good ones go again with their old time, so the page sees them age and says they are not known."""
    path = os.path.join(folder, LIMITS_FILE)
    for attempt in (0, 1):
        if os.path.islink(path) or not os.path.isfile(path):
            return None, 0
        limits = read_one(path, now, clean_limits)
        if limits is not None:
            return limits, 0
        if attempt == 0:
            time.sleep(pause)
    return (last if isinstance(last, dict) else None), 1


def read_one(path, now, clean=clean):
    try:
        with open(path, 'rb') as f:
            raw = f.read(ra.MAX_BYTES + 1)
        return clean(json.loads(raw.decode('utf-8-sig')), now) if len(raw) <= ra.MAX_BYTES else None
    except (OSError, ValueError, OverflowError, RecursionError, TypeError):
        return None


def newest_files(folder):
    """The session files, newest first. Links are not files here."""
    found = []
    with os.scandir(folder) as it:
        for e in it:
            try:
                if e.name.lower().endswith('.json') and e.name.lower() != LIMITS_FILE and e.is_file(follow_symlinks=False):
                    found.append((e.stat(follow_symlinks=False).st_mtime, e.name))
            except OSError:
                continue  # removed while we looked
    return [name for _, name in sorted(found, reverse=True)]


def read_folder(folder, last, now, pause=0.2):
    """({file name: session}, files not read, files past the limit). A file caught half written gets a
    second look, one wait for all of them, so many bad files take no longer than one. If it is still
    unreadable its last good session is sent again, so its time simply stops moving."""
    names = newest_files(folder)
    out, bad = {}, []
    for name in names[:MAX_FILES]:
        s = read_one(os.path.join(folder, name), now)
        if s is None:
            bad.append(name)
        elif s != LEFT_OUT:
            out[name] = s
    if bad:
        time.sleep(pause)
    unread = 0
    for name in bad:
        path = os.path.join(folder, name)
        s = read_one(path, now)
        if s is None:
            if not os.path.exists(path):
                continue  # removed while we looked
            unread += 1
            s = last.get(name)
        if isinstance(s, dict):
            out[name] = s
    return out, unread, max(0, len(names) - MAX_FILES)


def rows(files):
    """What to send: open sessions first, then the ended ones, each newest first."""
    when = lambda s: ra.parse_ts(s.get('end') or s['last_seen'])
    out = sorted(files.values(), key=when, reverse=True)
    return sorted(out, key=lambda s: s['status'] == 'ended')


def send(token, items, unread, more, limits, timeout=10):
    body = json.dumps({'p_token': token, 'p_sessions': items, 'p_unread': unread, 'p_more': more, 'p_limits': limits}).encode('utf-8')
    req = urllib.request.Request(
        ra.SUPABASE_URL + '/rest/v1/rpc/' + RPC, data=body, method='POST',
        headers={'apikey': ra.PUBLISHABLE_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def run(argv=None):
    """Send the set if due. Returns 0 sent or nothing to do, 1 skipped, 2+ failed."""
    ap = argparse.ArgumentParser(description="Send the local model's sessions and rails to the statusboard Rig tab.", add_help=argv is not None)
    ap.add_argument('--folder', default=DEFAULT_FOLDER, help='folder of session files')
    ap.add_argument('--home', default=ra.home_dir(), help='folder for token, state and log')
    ap.add_argument('--force', action='store_true', help='send even if not due')
    ap.add_argument('--dry-run', action='store_true', help='show what would be sent, send nothing')
    ap.add_argument('--verbose', action='store_true', help='print to the console as well as the log')
    ap.add_argument('--init', action='store_true', help=argparse.SUPPRESS)
    a, _ = ap.parse_known_args(sys.argv[1:] if argv is None else argv)
    if a.init:
        return 1  # rig_push.py --init only makes the token
    if not os.path.isdir(a.folder):
        if a.dry_run or a.verbose:
            print(f'{a.folder} is not there yet, so there is nothing to send.')
        return 1  # Local LLM's side is not installed yet: nothing to log every minute

    state_path = os.path.join(a.home, STATE_FILE)
    state = ra.load_state(state_path)
    last = state.get('sent') if isinstance(state.get('sent'), dict) else {}
    now = _dt.datetime.now(_dt.timezone.utc)
    try:
        files, unread, more = read_folder(a.folder, last, now)
        limits, bad = read_limits(a.folder, state.get('limits'), now)
    except OSError as e:
        return failed(a, state_path, state, f'cannot read {a.folder}: {e}', 3)
    unread += bad
    items = rows(files)
    more += max(0, len(items) - MAX_ROWS)
    items = items[:MAX_ROWS]
    if a.dry_run:
        print(json.dumps({'sessions': items, 'limits': limits, 'unread': unread, 'more': more}, indent=1))
        return 0
    if not (a.force or ra.due(state, files, now) or [unread, more, limits] != [state.get(k) for k in ('unread', 'more', 'limits')]):
        return 0
    try:
        with open(os.path.join(a.home, 'rig-token.txt'), encoding='utf-8') as f:
            token = f.read().strip()
    except OSError:
        return failed(a, state_path, state, 'no token; run rig_push.py --init first', 2)
    try:
        res = send(token, items, unread, more, limits)
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:300]
        return failed(a, state_path, state, f'push refused, HTTP {e.code}: {detail}', 4)
    except (urllib.error.URLError, OSError, ValueError) as e:
        return failed(a, state_path, state, f'push failed: {e}', 5)
    ra.save_state(state_path, {'sent': files, 'sent_at': now.isoformat(), 'unread': unread, 'more': more, 'limits': limits})
    # It sends every 5 minutes, so only news goes in the log, as in rig_alive.py.
    if a.verbose or 'sent' not in state or state.get('fault') or set(files) != set(last) or unread != state.get('unread'):
        ra.log(a.home, f'llm: sent {len(items)} sessions ({unread} files not read): {json.dumps(res)}', a.verbose)
    return 0


def failed(a, state_path, state, msg, rc):
    """Log a fault once, not every minute, and leave the record of the last good send alone."""
    if a.verbose or state.get('fault') != msg:
        ra.log(a.home, f'llm: {msg}', a.verbose)
        ra.save_state(state_path, dict(state, fault=msg))
    return rc


def run_safely(limit=LIMIT_S):
    """For rig_push.py: never raise, and give up waiting after the limit. The thread is a daemon, so
    it ends with the run and can't keep the next minute's push from starting."""
    code = [8]

    def guarded():
        try:
            code[0] = run()
        except Exception as e:  # noqa: BLE001 - a fault here must not touch anything else
            code[0] = 9
            try:
                ra.log(ra.home_dir(), f'llm: unexpected error: {e!r}', False)
            except Exception:  # noqa: BLE001
                pass
    t = threading.Thread(target=guarded, daemon=True)
    t.start()
    t.join(limit)
    return code[0]


if __name__ == '__main__':
    sys.exit(run(sys.argv[1:]))
