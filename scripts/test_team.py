"""Tests for the .env helpers in team.py: py -3.12 -m unittest discover -s scripts"""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import team  # noqa: E402

try:
    from dotenv import dotenv_values
except ImportError:
    dotenv_values = None

SAMPLE = (
    '# header\n'
    'CORS_ORIGINS="https://a.example" # memo\n'
    'AMP_AUTH_JWT_SECRET="" # a comment that is longer than forty chars\n'
    'export GEMINI_API_KEY=abc123\n'
    'PLAIN=value  # trailing\n'
    "SINGLE='it\\'s'\n"
    'HASH=a#b\n'
)


class EnvTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / '.env'

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, text, encoding='utf-8'):
        self.path.write_bytes(text.encode(encoding))

    def test_read_matches_dotenv_rules(self):
        self.write(SAMPLE)
        values = team.read_env(self.path)
        self.assertEqual(values['CORS_ORIGINS'], 'https://a.example')
        self.assertEqual(values['AMP_AUTH_JWT_SECRET'], '')
        self.assertEqual(values['GEMINI_API_KEY'], 'abc123')
        self.assertEqual(values['PLAIN'], 'value')
        self.assertEqual(values['SINGLE'], "it's")
        self.assertEqual(values['HASH'], 'a#b')

    @unittest.skipIf(dotenv_values is None, 'python-dotenv not installed')
    def test_read_same_as_python_dotenv(self):
        self.write(SAMPLE)
        self.assertEqual(team.read_env(self.path), dict(dotenv_values(self.path)))

    def test_set_keeps_inline_comment_and_blank_lines(self):
        self.write('A=1\n\n\nCORS_ORIGINS="https://a.example" # memo\nB=2\n')
        team.set_env(self.path, 'CORS_ORIGINS', 'x,y')
        self.assertEqual(self.path.read_bytes().decode(), 'A=1\n\n\nCORS_ORIGINS=x,y # memo\nB=2\n')

    def test_set_keeps_export_prefix_and_appends_missing_key(self):
        self.write('export GEMINI_API_KEY=old\nLAST=1')
        team.set_env(self.path, 'GEMINI_API_KEY', 'new')
        team.set_env(self.path, 'NEW_KEY', 'v')
        self.assertEqual(self.path.read_bytes().decode(), 'export GEMINI_API_KEY=new\nLAST=1\nNEW_KEY=v\n')
        self.assertEqual(team.read_env(self.path)['GEMINI_API_KEY'], 'new')

    def test_empty_secret_with_comment_is_replaced(self):
        self.write('AMP_AUTH_JWT_SECRET="" # a comment that is longer than forty chars\n')
        team.set_env(self.path, 'AMP_AUTH_JWT_SECRET', 'f' * 64)
        self.assertEqual(team.read_env(self.path)['AMP_AUTH_JWT_SECRET'], 'f' * 64)

    def test_bom_and_crlf_preserved(self):
        self.write('﻿A=1\r\nB=2\r\n')
        team.set_env(self.path, 'A', '9')
        self.assertEqual(self.path.read_bytes(), '﻿A=9\r\nB=2\r\n'.encode())
        self.assertEqual(team.read_env(self.path), {'A': '9', 'B': '2'})

    def test_failed_write_keeps_original(self):
        self.write(SAMPLE)
        with mock.patch.object(team.os, 'replace', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                team.set_env(self.path, 'PLAIN', 'changed')
        self.assertEqual(self.path.read_bytes().decode(), SAMPLE)
        self.assertEqual([p.name for p in Path(self.tmp.name).iterdir()], ['.env'])


if __name__ == '__main__':
    unittest.main()
