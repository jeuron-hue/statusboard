"""Tests for tools/rig_push.py (which lines it picks, how it reads the file) and tools/rig_news.py
(when it sends news.json). No network: the send is replaced with a fake."""
import datetime as dt
import importlib.util
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('rig_push', os.path.join(HERE, '..', 'tools', 'rig_push.py'))
rp = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(rp)
spec2 = importlib.util.spec_from_file_location('rig_news', os.path.join(HERE, '..', 'tools', 'rig_news.py'))
rn = importlib.util.module_from_spec(spec2)
spec2.loader.exec_module(rn)

NOW = dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc)


def iso(days):
    return (NOW + dt.timedelta(days=days)).isoformat()


class Pick(unittest.TestCase):
    def test_keeps_recent_and_open(self):
        lines = [
            {'project': 'a', 'job': 'old-done', 'event': 'claim', 'ts': iso(-20)},
            {'project': 'a', 'job': 'old-done', 'event': 'end', 'ts': iso(-19)},
            {'project': 'a', 'job': 'old-open', 'event': 'claim', 'ts': iso(-15)},
            {'project': 'b', 'job': 'new', 'event': 'claim', 'ts': iso(-1)},
            {'project': 'b', 'job': 'new', 'event': 'cancel', 'ts': iso(-0.5)},
        ]
        got = [(d['job'], d['event']) for d in rp.pick(lines, NOW)]
        self.assertEqual(got, [('old-open', 'claim'), ('new', 'claim'), ('new', 'cancel')])

    def test_caps_at_max_lines(self):
        lines = [{'project': 'p', 'job': f'j{i}', 'event': 'end', 'ts': iso(-1)} for i in range(2500)]
        got = rp.pick(lines, NOW)
        self.assertEqual(len(got), rp.MAX_LINES)
        self.assertEqual(got[-1]['job'], 'j2499')


class Read(unittest.TestCase):
    def test_skips_bad_lines_and_unknown_keys(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'claims.jsonl')
            with open(p, 'w', encoding='utf-8') as f:
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'claim', 'ts': '2026-12-15T15:21:30+08:00', 'holds': ['gpu'], 'note': 'x'}) + '\n')
                f.write('not json\n\n')
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'oops', 'ts': '2026-12-15T15:21:30+08:00'}) + '\n')
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'end', 'ts': 'yesterday'}) + '\n')
            lines, bad = rp.read_claims(p)
        self.assertEqual(bad, 3)
        self.assertEqual(lines, [{'project': 'a', 'job': 'j', 'event': 'claim', 'ts': '2026-12-15T15:21:30+08:00', 'holds': ['gpu']}])

    def test_fingerprint_is_sha256_hex(self):
        self.assertEqual(rp.fingerprint('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

    def test_needs_a_token(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(rp.main(['--home', d, '--claims', os.path.join(d, 'none.jsonl')]), 2)


NEWS = {'run_date': '2026-12-20', 'run_date_display': '20/12/26', 'start_sgt': '0707', 'end_sgt': '0721',
        'sites_read': 9, 'sites_total': 9, 'sites': [{'name': 'CNA', 'status': 'OK', 'note': '', 'headlines': []}], 'breach_watch': []}


class News(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        self.path = os.path.join(self.home, 'news.json')
        with open(os.path.join(self.home, 'rig-token.txt'), 'w', encoding='utf-8') as f:
            f.write('t' * 43 + '\n')
        self.sent = []
        self.fail = False
        real = rn.send

        def fake(token, news, mtime_iso, timeout=20):
            if self.fail:
                raise rn.urllib.error.URLError('offline')
            self.sent.append(news['run_date'])
            return {'run_date': news['run_date'], 'rows': 1}
        rn.send = fake
        self.addCleanup(setattr, rn, 'send', real)
        self.addCleanup(self.tmp.cleanup)

    def write(self, news):
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump(news, f)

    def run_once(self, *extra):
        return rn.run(['--home', self.home, '--news', self.path, *extra])

    def test_first_run_sends_even_an_old_file(self):
        self.write(NEWS)
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(self.sent, ['2026-12-20'])

    def test_unchanged_file_is_not_sent_again(self):
        self.write(NEWS)
        self.run_once()
        self.run_once()
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.run_once('--force'), 0)
        self.assertEqual(len(self.sent), 2)

    def test_changed_file_is_sent(self):
        self.write(NEWS)
        self.run_once()
        self.write(dict(NEWS, run_date='2026-12-21'))
        self.run_once()
        self.assertEqual(self.sent, ['2026-12-20', '2026-12-21'])

    def test_state_from_another_version_counts_as_changed(self):
        self.write(NEWS)
        with open(self.path, 'rb') as f:
            sha = rn.digest(f.read())
        self.assertTrue(rn.needs_send(None, sha))
        self.assertTrue(rn.needs_send({'sha256': sha}, sha))
        self.assertFalse(rn.needs_send({'v': rn.STATE_VERSION, 'sha256': sha}, sha))

    def test_failed_send_is_tried_again(self):
        self.write(NEWS)
        self.fail = True
        self.assertEqual(self.run_once(), 5)
        self.fail = False
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(self.sent, ['2026-12-20'])

    def test_missing_or_bad_file_sends_nothing(self):
        self.assertEqual(self.run_once(), 1)
        with open(self.path, 'w', encoding='utf-8') as f:
            f.write('{"run_date": "2026-12-2')  # half written
        self.assertEqual(self.run_once(), 3)
        self.write({'sites': []})
        self.assertEqual(self.run_once(), 3)
        self.assertEqual(self.sent, [])

    def test_run_safely_never_raises(self):
        real = rn.run
        rn.run = lambda argv=None: 1 / 0
        try:
            self.assertEqual(rn.run_safely(), 9)
        finally:
            rn.run = real


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0]])
