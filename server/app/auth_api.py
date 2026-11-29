"""AMP user authentication. Separate from the anonymous consultation API.

This stage intentionally does NOT persist member case records. Case DB is a later milestone.
"""
import hashlib
import hmac
import os
import secrets
import threading
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import jwt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy import DateTime, ForeignKey, Integer, String, create_engine, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

router = APIRouter(tags=['회원 인증'])
bearer = HTTPBearer(auto_error=False)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = 'users'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(300), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class RevokedToken(Base):
    __tablename__ = 'revoked_tokens'
    jti: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey('users.id'), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class RegisterRequest(BaseModel):
    # Do not strip whitespace globally: leading/trailing spaces are part of the password.
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)

    @field_validator('name')
    @classmethod
    def normalize_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError('이름을 입력해야 합니다.')
        return value


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    email: EmailStr
    password: str


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    email: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = 'bearer'


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    rounds = 310_000
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, rounds)
    return f'pbkdf2_sha256${rounds}${salt.hex()}${digest.hex()}'


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, n, salt, digest = encoded.split('$')
        iterations = int(n)
        if algorithm != 'pbkdf2_sha256' or not 100_000 <= iterations <= 2_000_000:
            return False
        test = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), iterations)
        return hmac.compare_digest(test, bytes.fromhex(digest))
    except (ValueError, TypeError):
        return False


# Serialize the first DB initialization within a process. For multiple workers,
# use an explicit database migration / deployment init step instead.
_settings_init_lock = threading.Lock()


@lru_cache(maxsize=1)
def _load_settings():
    # Do not use an insecure default. Anonymous consultations still work if auth is unconfigured.
    secret = os.getenv('AMP_AUTH_JWT_SECRET', '')
    if len(secret) < 32:
        raise RuntimeError('AMP_AUTH_JWT_SECRET must contain at least 32 random characters')
    default_db = Path(__file__).resolve().parent.parent / '.local' / 'auth.sqlite3'
    url = os.getenv('AMP_AUTH_DB_URL', f'sqlite:///{default_db.as_posix()}')
    if url.startswith('sqlite:///') and ':memory:' not in url:
        Path(url.removeprefix('sqlite:///')).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(url, connect_args={'check_same_thread': False} if url.startswith('sqlite:') else {})
    Base.metadata.create_all(engine)  # Prototype only; use migrations before production.
    return secret, sessionmaker(engine, expire_on_commit=False)


def settings():
    # Include the cache lookup in the lock so there can be only one first init.
    with _settings_init_lock:
        return _load_settings()


# Preserve the test utility used by existing callers.
settings.cache_clear = _load_settings.cache_clear


def get_db():
    try:
        _, factory = settings()
    except RuntimeError:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, '인증 서버 환경설정이 필요합니다.') from None
    with factory() as session:
        yield session


def get_secret():
    try:
        return settings()[0]
    except RuntimeError:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, '인증 서버 환경설정이 필요합니다.') from None


def current_user(credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
                 session: Session = Depends(get_db)) -> User:
    if credentials is None or credentials.scheme.lower() != 'bearer':
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, '로그인이 필요합니다.')
    try:
        claims = jwt.decode(credentials.credentials, get_secret(), algorithms=['HS256'],
                            options={'require': ['sub', 'exp', 'iat', 'jti']})
        user_id = int(claims['sub'])
        jti = claims['jti']
        if not isinstance(jti, str) or not jti or session.get(RevokedToken, jti):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, '사용할 수 없는 인증 토큰입니다.')
    except (jwt.PyJWTError, ValueError, TypeError, KeyError):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, '유효하지 않은 인증 토큰입니다.') from None
    user = session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, '사용자 계정을 찾을 수 없습니다.')
    return user


@router.post('/api/auth/register', response_model=UserResponse, status_code=201)
def register(payload: RegisterRequest, session: Session = Depends(get_db)):
    email = str(payload.email).lower()
    if session.scalar(select(User.id).where(User.email == email)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, '이미 가입한 이메일입니다.')
    user = User(name=payload.name, email=email, password_hash=hash_password(payload.password))
    session.add(user)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, '이미 가입한 이메일입니다.') from None
    session.refresh(user)
    return user


@router.post('/api/auth/login', response_model=TokenResponse)
def login(payload: LoginRequest, session: Session = Depends(get_db)):
    user = session.scalar(select(User).where(User.email == str(payload.email).lower()))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, '이메일 또는 비밀번호가 올바르지 않습니다.')
    now = datetime.now(timezone.utc)
    token = jwt.encode({'sub': str(user.id), 'iat': now, 'exp': now + timedelta(minutes=30),
                        'jti': secrets.token_hex(16)}, get_secret(), algorithm='HS256')
    return TokenResponse(access_token=token)


@router.get('/api/users/me', response_model=UserResponse)
def me(user: User = Depends(current_user)):
    return user


@router.post('/api/auth/logout', status_code=204)
def logout(credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
           user: User = Depends(current_user), session: Session = Depends(get_db)):
    claims = jwt.decode(credentials.credentials, get_secret(), algorithms=['HS256'])
    session.add(RevokedToken(jti=claims['jti'], user_id=user.id,
                             expires_at=datetime.fromtimestamp(claims['exp'], timezone.utc)))
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, '이미 로그아웃된 토큰입니다.') from None
    return None
