# AMP 인증 PR 수정 패치 (2026-11-29)

기준: `AMP_main_auth_session_integrated_20261129.zip` (기존에 올린 인증 통합본)

수정된 파일은 정확히 다음 두 개입니다.

- `server/app/auth_api.py` — 비밀번호 앞뒤 공백 유지; 이름만 공백 정규화; 최초 DB 초기화 부분에 프로세스 내 스레드 Lock 적용
- `server/tests/test_auth_integration.py` — `unittest.TestCase` 방식으로 변경; 비밀번호 공백 및 동시 초기화 테스트 추가

## PR 적용

1. 기존 PR 브랜치로 이동한 뒤 ZIP의 `server/` 폴더 내용을 **동일한 상대 경로**에 반영하세요. 다른 파일은 수정할 필요가 없습니다.
2. DB 파일이 이미 Git에 추적되고 있는지 루트에서 확인:
   `git ls-files -- server/.local`
3. 추적되고 있으면 Git 인덱스에서만 제외:
   `git rm -r --cached --ignore-unmatch server/.local`
   (`server/.gitignore`에는 `.local/` 규칙이 이미 있음.)
4. `git diff -- server/app/auth_api.py server/tests/test_auth_integration.py` 및 `git status`로 검토하세요.
5. 의존성 설치 후 `cd server`에서 `py -m unittest discover -s tests -p test_auth_integration.py -v` 실행.
6. `git add server/app/auth_api.py server/tests/test_auth_integration.py` 실행 후 필요하면 DB 추적 제거 변경을 함께 커밋하고 PR 브랜치에 push.

## 환경변수

`AMP_AUTH_JWT_SECRET`: 팀 서버에서 별도로 생성한 랜덤 키(32자 이상). **PR 또는 ZIP에 실제 비밀값을 포함하지 마세요**.

`AMP_AUTH_DB_URL`: 개발용 예시 `sqlite:///./.local/auth.sqlite3` (`server` 작업 디렉터리 기준). 공유 환경에서 SQLite 파일 하나를 각자의 PC에 둔다고 회원 데이터가 공유되지는 않습니다. 팀 운영 환경은 하나의 공통 DB를 구성하세요.

## 제한

Lock은 **단일 프로세스 내 스레드 간** `settings()` 최초 DB 초기화 충돌 방지용입니다. 다중 프로세스/워커 간 동시 초기화를 해결하지는 않으며 운영 배포에서는 별도 마이그레이션이 필요합니다.
