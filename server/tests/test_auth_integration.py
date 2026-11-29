"""Authentication regression tests run without external Gemini API/service."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app import auth_api


def test_auth_flow_and_account_isolation(tmp_path, monkeypatch):
    monkeypatch.setenv('AMP_AUTH_JWT_SECRET', 'a' * 64)
    monkeypatch.setenv('AMP_AUTH_DB_URL', f'sqlite:///{tmp_path / "users.sqlite3"}')
    auth_api.settings.cache_clear()
    app = FastAPI()
    app.include_router(auth_api.router)
    with TestClient(app) as c:
        assert c.post('/api/auth/register', json={'name': 'Alice', 'email': 'a@example.com', 'password': 'long-password'}).status_code == 201
        assert c.post('/api/auth/register', json={'name': 'Alice', 'email': 'a@example.com', 'password': 'long-password'}).status_code == 409
        assert c.post('/api/auth/register', json={'name': 'Bob', 'email': 'b@example.com', 'password': 'long-password'}).status_code == 201
        assert c.post('/api/auth/login', json={'email': 'a@example.com', 'password': 'wrong'}).status_code == 401
        token_a = c.post('/api/auth/login', json={'email': 'a@example.com', 'password': 'long-password'}).json()['access_token']
        token_b = c.post('/api/auth/login', json={'email': 'b@example.com', 'password': 'long-password'}).json()['access_token']
        assert c.get('/api/users/me').status_code == 401
        assert c.get('/api/users/me', headers={'Authorization': f'Bearer {token_a}'}).json()['email'] == 'a@example.com'
        assert c.get('/api/users/me', headers={'Authorization': f'Bearer {token_b}'}).json()['email'] == 'b@example.com'
        assert c.post('/api/auth/logout', headers={'Authorization': f'Bearer {token_a}'}).status_code == 204
        assert c.get('/api/users/me', headers={'Authorization': f'Bearer {token_a}'}).status_code == 401
        assert c.get('/api/users/me', headers={'Authorization': f'Bearer {token_b}'}).status_code == 200
    auth_api.settings.cache_clear()


def test_input_validation(tmp_path, monkeypatch):
    monkeypatch.setenv('AMP_AUTH_JWT_SECRET', 'b' * 64)
    monkeypatch.setenv('AMP_AUTH_DB_URL', f'sqlite:///{tmp_path / "users2.sqlite3"}')
    auth_api.settings.cache_clear()
    app = FastAPI()
    app.include_router(auth_api.router)
    with TestClient(app) as c:
        assert c.post('/api/auth/register', json={'name': 'T', 'email': 'invalid', 'password': 'long-password'}).status_code == 422
        assert c.post('/api/auth/register', json={'name': 'T', 'email': 'a@example.com', 'password': 'short'}).status_code == 422
    auth_api.settings.cache_clear()
