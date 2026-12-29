"""rig_line: show a piece of work on the statusboard Rig tab with one command.

For a World Sim Claude Code thread on the rig, or a claude-rig window opened by hand. It writes one
small file in E:\\rig-board\\sessions, which rig_alive.py sends to the Rig tab within a minute. The
file is the format both projects agreed on 26/12/26. It is a line on the board, not a booking:
jobs that need one are still booked with rigboard.py.

Say what is happening, each time the baton passes:

  py E:\\rig-board\\code\\rig_line.py set --project worldsim --session rig-tidy --state running --step pytest
  py E:\\rig-board\\code\\rig_line.py set --project worldsim --session rig-tidy --state waiting_chat --waits-for "Chat 39: read the test result"

  state is one of
    queued        not started; add --start-by 1430 if you know it
    running       working
    waiting_job   --waits-for project/job, as booked
    waiting_chat  --waits-for "chat name: what is asked"
    needs_gary    --waits-for "what Gary has to do"
    finished      add --next "what Gary opens next" if there is anything
    failed        it stays in view as needing Gary until it runs again or is cleared

Run a long command and keep the line alive while it runs (the time is rewritten every 5 minutes, so
the board can tell a dead one). Everything after -- is the command:

  py E:\\rig-board\\code\\rig_line.py run --project worldsim --session rig-tidy --step pytest -- py -m pytest
  py E:\\rig-board\\code\\rig_line.py run --project worldsim --session rig-tidy --state waiting_job --waits-for worldsim/pytest -- py D:\\LocalLLM\\jobs\\rigboard.py run ...

  It ends with the command's own exit code, and the line goes back to running with the result
  under it. Use --then finished to end the line there instead.

Look, or take a line off:

  py E:\\rig-board\\code\\rig_line.py show
  py E:\\rig-board\\code\\rig_line.py clear --project worldsim --session rig-tidy

Good to know:
- --project is worldsim or localllm. The worker reads "World Sim rig" or "claude-rig window"
  unless --worker says otherwise.
- since is set by itself when the baton passes: a new state, or another job to wait for.
- step, progress, waits-for, next and start-by stay as they are while the state does. A new state
  drops them all but step, and a new step drops the progress. An empty text ("") takes one off.
- A line set by hand has nothing rewriting its time, so it says so (signs false), and the board
  shows when it was last updated instead of calling it dead.
- Old World Sim lines go by themselves: finished after 1 day; queued, running and waiting for a job
  after 2 days with no update; failed and waiting for a chat after 8. One that needs Gary stays
  until it changes. Local LLM's lines are never cleared from here: its own launcher does that.
- It refuses to write over a line that claude-rig's launcher keeps. Pick another --session name.
- No secrets: Gary reads these lines on his phone, and they leave the rig.

Only the Python standard library is used.
"""
import argparse
import datetime as _dt
import json
import os
import re
import subprocess
import sys
import time

FOLDER = r'E:\rig-board\sessions'
PROJECTS = {'worldsim': 'World Sim rig', 'localllm': 'claude-rig window'}
STATES = ('queued', 'running', 'waiting_job', 'waiting_chat', 'needs_gary', 'finished', 'failed')
ENDED = ('finished', 'failed')
SIGNED = ('queued', 'running', 'waiting_job')  # the states the board expects a sign of life from
NAMED = ('waiting_job', 'waiting_chat', 'needs_gary')  # the states that must say who or what
LIMITS = {'project': 40, 'session': 60, 'worker': 40, 'step': 60, 'progress': 60, 'waits_for': 120, 'next': 120}
SIGN_EVERY = 300
KEEP_DAYS = {'finished': 1, 'queued': 2, 'running': 2, 'waiting_job': 2, 'failed': 8, 'waiting_chat': 8}


class Refused(Exception):
    """Something the person at the keyboard has to put right. Shown as one line."""


def now():
    return _dt.datetime.now().astimezone().replace(microsecond=0)


def parse_ts(s):
    try:
        t = _dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    except (AttributeError, ValueError):
        return None
    return t if t.tzinfo else None


def clock(s, at):
    """--start-by: 1430 or 14:30 (the next time the clock says so), or an ISO time with offset."""
    m = re.fullmatch(r'([01]\d|2[0-3]):?([0-5]\d)', s)
    if m:
        t = at.replace(hour=int(m[1]), minute=int(m[2]), second=0)
        # a few hours back is a start that is late, not one for tomorrow
        return t + _dt.timedelta(days=1) if at - t > _dt.timedelta(hours=6) else t
    t = parse_ts(s)
    if t is None:
        raise Refused(f'--start-by {s!r} is not a time. Give 1430, or an ISO time with its offset.')
    return t


def one_line(v, limit):
    return ' '.join(''.join(c if c.isprintable() else ' ' for c in v).split())[:limit].strip()


def path_of(folder, project, session):
    return os.path.join(folder, re.sub(r'[^A-Za-z0-9._-]', '_', f'{project}-{session}') + '.json')


def retry(do):
    """Windows refuses to replace or delete a file while another program has it open for reading,
    which the board's sender does for a moment every minute. So try for about 2 seconds."""
    for wait in (0.05, 0.1, 0.25, 0.5, 1.0, None):
        try:
            return do()
        except PermissionError:
            if wait is None:
                raise
            time.sleep(wait)


def read(path):
    def load():
        with open(path, encoding='utf-8-sig') as f:
            return json.load(f)
    try:
        d = retry(load)
    except (OSError, ValueError):
        return None
    return d if isinstance(d, dict) else None


def write(path, line):
    """The whole file in one step: a reader sees the old line or the new one, never half of one."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f'{path}.{os.getpid()}.tmp'  # the sender reads only names that end in .json
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(line, f, ensure_ascii=False, indent=1)
        retry(lambda: os.replace(tmp, path))
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass


def existing(folder, project, session):
    """(path, the line there now or None). Refuses a line that is not this tool's to change."""
    path = path_of(folder, project, session)
    old = read(path)
    if old is None:
        if project == 'localllm' and os.path.exists(path):
            raise Refused(f'{os.path.basename(path)} is there but cannot be read. Pick another --session name.')
        return path, None
    if (old.get('project'), old.get('session')) != (project, session):
        raise Refused(f"{os.path.basename(path)} is the line of {old.get('project')}/{old.get('session')}. Pick another --session name.")
    if project == 'localllm' and old.get('worker') in (None, '', 'claude-rig'):
        raise Refused(f"claude-rig's launcher keeps the line {project}/{session}. Pick another --session name.")
    return path, old


def make(old, project, session, state, at, signed=False, worker=None, start_by=None, **texts):
    """The new line from the old one and what was given. None means not given, '' takes a text off."""
    old = old or {}
    same = old.get('state') == state
    line = {'project': project, 'session': session, 'worker': one_line(worker or '', 40) or old.get('worker') or PROJECTS[project]}
    for k in ('step', 'progress', 'waits_for', 'next'):
        v = texts.get(k)
        keep = same or k == 'step'
        if k == 'progress' and line.get('step') != old.get('step'):
            keep = False  # it was about the step before
        v = old.get(k) if v is None and keep else v
        if v:
            line[k] = one_line(v, LIMITS[k])
    if state in NAMED and not line.get('waits_for'):
        raise Refused(f'{state} needs --waits-for, so the line can say who or what it waits for.')
    line['state'] = state
    passed = not same or (state == 'waiting_job' and line['waits_for'] != old.get('waits_for'))
    line['since'] = at.isoformat() if passed or not parse_ts(old.get('since')) else old['since']
    # A line that had ended starts afresh. A queued one has not started.
    started = old.get('started') if parse_ts(old.get('started')) and (old.get('state') not in ENDED or state in ENDED) else None
    if started or state != 'queued':
        line['started'] = started or at.isoformat()
    if state == 'queued' and (start_by or (same and start_by is None and old.get('start_by'))):
        line['start_by'] = clock(start_by, at).isoformat() if start_by else old['start_by']
    if state in ENDED:
        line['ended'] = old['ended'] if same and parse_ts(old.get('ended')) else at.isoformat()
    line['ts'] = at.isoformat()
    if state in SIGNED and not signed:
        line['signs'] = False
    return line


def tidy(folder=FOLDER, at=None):
    """Remove World Sim lines past their time (KEEP_DAYS). Returns the names that went. Lines of
    any other project, files it can't read and lines that need Gary are left alone."""
    at, gone = at or now(), []
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return gone
    for name in names:
        # The name is a cheap first look, so Local LLM's files are not even opened.
        if not (name.lower().startswith('worldsim-') and name.lower().endswith('.json')):
            continue
        path = os.path.join(folder, name)
        d = read(path) or {}
        ts = parse_ts(d.get('ts'))
        if d.get('project') != 'worldsim' or d.get('state') not in KEEP_DAYS or ts is None:
            continue
        if at - ts > _dt.timedelta(days=KEEP_DAYS[d['state']]):
            try:
                os.remove(path)
                gone.append(name[:-5])
            except OSError:
                pass  # in use just now: the next run gets it
    return gone


def set_line(a, state, signed=False, **over):
    path, old = existing(a.folder, a.project, a.session)
    texts = dict({'worker': a.worker, 'step': a.step, 'progress': a.progress, 'waits_for': a.waits_for, 'next': a.next,
                  'start_by': a.start_by}, **over)
    line = make(old, a.project, a.session, state, now(), signed, **texts)
    write(path, line)
    return path, line


def run(a, command):
    """Run the command with the line signed every 5 minutes, then pass its exit code on."""
    during, path = a.state or 'running', path_of(a.folder, a.project, a.session)
    try:
        # the result of the command before this one goes
        set_line(a, during, signed=True, progress=a.progress or '')
    except OSError as e:
        print(f'rig_line: could not write the line, running the command anyway: {e}', file=sys.stderr)
    try:
        child = subprocess.Popen(command)
    except OSError as e:
        set_line(a, 'running', progress=f'could not start the command: {e.strerror or e}')
        raise Refused(f'could not start {command[0]!r}: {e}') from None
    while True:
        try:
            rc = child.wait(timeout=SIGN_EVERY)
            break
        except subprocess.TimeoutExpired:
            sign(path, during)
        except KeyboardInterrupt:
            continue  # the command got the Ctrl+C too: wait for it to stop, so the line tells the truth
    cur = read(path)
    if cur and cur.get('state') == during:  # else someone gave the line a newer state meanwhile
        done = f"{cur.get('step') or os.path.basename(command[0])} ended, exit code {rc}"
        try:
            set_line(a, a.then or 'running', waits_for=None, start_by=None, progress=done)
        except (OSError, Refused) as e:
            print(f'rig_line: could not write the last line: {e}', file=sys.stderr)
    return rc


def sign(path, during):
    """Rewrite the time, keeping whatever else the line says now. A fault here never stops the command."""
    cur = read(path)
    if not cur or cur.get('state') != during:
        return
    cur['ts'] = now().isoformat()
    cur.pop('signs', None)
    try:
        write(path, cur)
    except OSError as e:
        print(f'rig_line: could not sign the line: {e}', file=sys.stderr)


def show(folder):
    names = sorted(n for n in os.listdir(folder) if n.lower().endswith('.json')) if os.path.isdir(folder) else []
    for n in names:
        d = read(os.path.join(folder, n))
        if d is None:
            print(f'{n}: cannot be read')
            continue
        since = parse_ts(d.get('since'))
        print(' | '.join(str(x) for x in (d.get('worker') or '-', f"{d.get('project')}/{d.get('session')}", d.get('step') or '-', d.get('state'),
                                          d.get('waits_for') or '-', f"since {since.astimezone():%d/%m/%y %H%M} hrs" if since else '-')))
    if not names:
        print('No lines.')


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    command = None
    if '--' in argv:
        cut = argv.index('--')
        argv, command = argv[:cut], argv[cut + 1:]
    ap = argparse.ArgumentParser(prog='rig_line.py', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    for name, words in (('set', 'write or update a line'), ('run', 'run a command and keep its line alive'),
                        ('clear', 'take a line off'), ('show', 'list the lines on the rig')):
        p = sub.add_parser(name, help=words)
        p.add_argument('--folder', default=FOLDER, help=argparse.SUPPRESS)
        if name == 'show':
            continue
        p.add_argument('--project', required=True, choices=sorted(PROJECTS))
        p.add_argument('--session', required=True, help='name of the piece of work, the same each time')
        if name == 'clear':
            continue
        p.add_argument('--state', required=name == 'set', choices=STATES if name == 'set' else SIGNED)
        if name == 'run':
            p.add_argument('--then', choices=('running',) + ENDED, help='state when the command has ended (default running)')
        for k in ('worker', 'step', 'progress', 'waits-for', 'next', 'start-by'):
            p.add_argument('--' + k)
    a = ap.parse_args(argv)
    if a.cmd == 'run' and not command:
        ap.error('run needs the command after --')
    if a.cmd != 'run' and command is not None:
        ap.error('only run takes a command after --')
    try:
        if a.cmd == 'show':
            show(a.folder)
            return 0
        a.session = one_line(a.session, LIMITS['session'])
        if not a.session:
            raise Refused('--session is empty.')
        if a.cmd == 'clear':
            path, old = existing(a.folder, a.project, a.session)
            if old is None:
                raise Refused(f'there is no line {a.project}/{a.session}.')
            retry(lambda: os.remove(path))
            print(f'Cleared {a.project}/{a.session}.')
            return 0
        if a.cmd == 'run':
            tidy(a.folder)
            return run(a, command)
        _, line = set_line(a, a.state)
        tidy(a.folder)
        print(f"{line['worker']}: {a.project}/{a.session} is {line['state']} since {parse_ts(line['since']):%H%M} hrs. On the Rig tab within a minute.")
        return 0
    except (Refused, OSError) as e:
        print(f'rig_line: {e}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
