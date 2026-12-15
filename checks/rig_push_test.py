"""Tests for tools/rig_push.py: which lines it picks and how it reads the file. No network."""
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


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0]])
