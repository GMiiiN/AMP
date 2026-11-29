"""unittest-based auth integration tests; no external Gemini service required."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor

from fastapi import FastAPI
from fastapi.testclient import TestClient
from app import auth_api


class AuthIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / 'users.sqlite3'
        self.env_patch = patch.dict(os.environ, {
            'AMP_AUTH_JWT_SECRET': 'test-only-secret-not-for-production-' * 2,
            'AMP_AUTH_DB_URL': f'sqlite:///{self.db_path.as_posix()}',
        })
        self.env_patch.start()
        auth_api.settings.cache_clear()
        app = FastAPI()
        app.include_router(auth_api.router)
        self.client = TestClient(app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        # Release SQLite connection pool before removing the test directory.
        auth_api.settings()[1].kw['bind'].dispose()
        auth_api.settings.cache_clear()
        self.env_patch.stop()
        self.temp_dir.cleanup()

    def register(self, name, email, password):
        return self.client.post('/api/auth/register', json={
            'name': name, 'email': email, 'password': password,
        })

    def login(self, email, password):
        return self.client.post('/api/auth/login', json={
            'email': email, 'password': password,
        })

    def test_auth_flow_and_account_isolation(self):
        self.assertEqual(self.register('Alice', 'a@example.com', 'long-password').status_code, 201)
        self.assertEqual(self.register('Alice', 'a@example.com', 'long-password').status_code, 409)
        self.assertEqual(self.register('Bob', 'b@example.com', 'long-password').status_code, 201)
        self.assertEqual(self.login('a@example.com', 'wrong').status_code, 401)
        a = self.login('a@example.com', 'long-password')
        b = self.login('b@example.com', 'long-password')
        self.assertEqual(a.status_code, 200)
        self.assertEqual(b.status_code, 200)
        token_a = a.json()['access_token']
        token_b = b.json()['access_token']
        headers_a = {'Authorization': f'Bearer {token_a}'}
        headers_b = {'Authorization': f'Bearer {token_b}'}
        self.assertEqual(self.client.get('/api/users/me').status_code, 401)
        self.assertEqual(self.client.get('/api/users/me', headers=headers_a).json()['email'], 'a@example.com')
        self.assertEqual(self.client.get('/api/users/me', headers=headers_b).json()['email'], 'b@example.com')
        self.assertEqual(self.client.post('/api/auth/logout', headers=headers_a).status_code, 204)
        self.assertEqual(self.client.get('/api/users/me', headers=headers_a).status_code, 401)
        self.assertEqual(self.client.get('/api/users/me', headers=headers_b).status_code, 200)

    def test_input_validation(self):
        self.assertEqual(self.register('T', 'invalid', 'long-password').status_code, 422)
        self.assertEqual(self.register('T', 'a@example.com', 'short').status_code, 422)
        self.assertEqual(self.register('   ', 'a@example.com', 'long-password').status_code, 422)

    def test_password_whitespace_is_significant(self):
        pw = '  keep the spaces  '
        self.assertEqual(self.register('  Alice  ', 'a@example.com', pw).status_code, 201)
        self.assertEqual(self.login('a@example.com', pw).status_code, 200)
        self.assertEqual(self.login('a@example.com', pw.strip()).status_code, 401)
        self.assertEqual(self.login('a@example.com', ' ' + pw).status_code, 401)
        self.assertEqual(self.client.get('/api/users/me').status_code, 401)

    def test_concurrent_database_initialization(self):
        # Exercise simultaneous first calls with an empty settings cache.
        auth_api.settings.cache_clear()
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: auth_api.settings()[0], range(8)))
        self.assertEqual(len(results), 8)
        self.assertTrue(all(x == results[0] for x in results))
        self.assertTrue(self.db_path.is_file())


if __name__ == '__main__':
    unittest.main()
