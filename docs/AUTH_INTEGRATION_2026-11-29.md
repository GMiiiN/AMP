# 2026-11-29 AMP 인증·임시 기록 격리 통합 변경점

기준: 사용자가 제공한 `AMP-main.zip` (기존 상담/판례 코드 유지)

## 적용 범위 (1순위·2순위)
- `server/app/auth_api.py` (신규): SQLAlchemy 사용자 SQLite DB, PBKDF2-SHA256 해시, JWT 30분, 토큰 폐기 테이블, 회원가입/로그인/내 정보/로그아웃 API.
- `server/app/main.py` (수정): 인증 라우터 연결 및 CORS Authorization 지원. 기존 상담 라우터 유지.
- `server/requirements.txt` (수정): SQLAlchemy, PyJWT, email-validator 의존성 추가.
- `server/.env.example` (수정): 인증 비밀키와 DB 경로 설명 추가.
- `server/.gitignore` (신규): 로컬 인증 DB·비밀키 제외.
- `server/tests/test_auth_integration.py` (신규): 인증·계정 분리·로그아웃 토큰 폐기 자동 테스트.
- `app/src/services/auth.ts` (신규): FastAPI 인증 HTTP 클라이언트.
- `app/src/state/AppProvider.tsx` (수정): 비회원/회원의 사건·상담 데이터 AsyncStorage 자동저장/복구 제거, 이전 로컬 기록 삭제, 메모리 세션 초기화, 회원 인증 상태 관리.
- `app/src/screens/Account.tsx` (수정): 메모리 체험 계정 생성·비밀번호 비교 제거, FastAPI 회원가입·로그인 연결, 로그아웃 및 안내 문구 수정.

## 복사·실행
1. 이 ZIP은 **전체 프로젝트**입니다. Git에서 새 브랜치를 만들고, 기존 작업본을 백업한 뒤 파일 변경 사항을 검토하세요. 이전의 add-only ZIP과 다르게 기존 파일 일부가 변경되었습니다.
2. `server/.env.example`을 참고하여 `server/.env`에 `AMP_AUTH_JWT_SECRET`(최소 32자리 난수)를 **직접 추가**합니다. 기존 `GEMINI_API_KEY`, `GEMINI_MODEL` 및 다른 값은 그대로 유지합니다. 실제 `.env`는 압축 파일에 포함하지 않았습니다.
3. 서버 위치에서 `py -m pip install -r requirements.txt` 후 `py -m uvicorn app.main:app --host 0.0.0.0 --port 8000` 실행.
4. 앱의 `app/.env`에 `EXPO_PUBLIC_API_URL=http://<PC의 LAN IP>:8000`, `EXPO_PUBLIC_USE_API=true`를 설정합니다. 파일이 없으면 `.env.example`을 복사합니다.
5. 앱 위치에서 `npm ci`, `npx expo start --clear` 실행. 폰과 PC는 같은 네트워크에서 연결해야 합니다.
6. 서버 Swagger: `http://127.0.0.1:8000/docs`에 `/api/auth/register`, `/api/auth/login`, `/api/users/me`, `/api/auth/logout`가 나타납니다.

## 직접 확인할 시나리오
- 비회원 상담/사건 만들기 → 로그인 성공 → 이전 비회원 사건이 보이지 않음.
- 회원 가입 → 로그인 → 마이페이지 사용자 이름·이메일 확인.
- 회원 세션에서 임시 사건 만들기 → 로그아웃 → 비회원 사건 목록이 비어 있음.
- 다른 사용자 로그인 → 이전 계정의 임시 사건 미표시.
- 앱 프로세스 종료 후 재시작 → 비회원 상담 및 사건 복구되지 않음.
- 인증 API 검증: `cd server && py -m pytest -q tests/test_auth_integration.py`.

## 미구현·제한
- **회원 사건 서버 DB 저장/조회/수정/삭제는 아직 미구현**입니다. 회원 사건도 세션 메모리에서만 관리되며 로그인 시 이전 사건이 복구되지 않습니다. 팀장 시연용 영구 사건 관리에 사용하지 마세요.
- 토큰은 기기에 영구 저장하지 않고 메모리에만 둡니다. 앱 재시작 시 다시 로그인합니다. 향후 보안 저장소와 refresh token 기능은 별도 설계가 필요합니다.
- 비회원에서 회원 전환 시 임시 기록을 자동 업로드하지 않습니다.
- 회원 이름 수정, 회원 탈퇴, 운영 DB 마이그레이션, 배포 및 앱 스토어 출시는 이 단계 범위가 아닙니다.
- 서버 토큰 폐기 호출이 네트워크 오류로 실패하면 기기는 즉시 로그아웃하지만 토큰의 서버 측 무효화는 보장되지 않습니다(최대 30분 만료).
- 기존 `@lifelaw/mobile/v1` AsyncStorage 데이터는 이전 버전 데이터 정책에 따라 시작 시 삭제합니다. 원본 데이터가 필요하면 **업데이트 전 백업**하세요.
- 메모리 임시 저장은 프로세스 종료 후 복구하지 않음을 뜻하며 운영체제가 백그라운드 앱을 유지하는 동안 메모리는 남을 수 있습니다.
- 상담 내용은 외부 Gemini API로 전송될 수 있으므로 앱 임시 저장과 서버/외부 API의 저장·로그 정책은 구분해야 합니다.
- 테스트 환경에 `google-genai`가 없어 기존 상담 테스트를 실행하지 못했습니다. Android/iOS 실제 기기 테스트 및 프론트엔드 전체 타입 검사는 미완료입니다.

## 안전성 주의
- 실제 이메일과 비밀번호, 상담 민감정보는 개발/시연 테스트에서 가짜 데이터만 사용하세요.
- 기본 DB는 `server/.local/auth.sqlite3`에 생성됩니다. 배포 시 SQLite의 영속 디스크/DB 백업 및 운영 인증 보안 강화를 별도 검토해야 합니다.
- 시연 전에 회원 영구 사건 저장 여부를 안내하고 서버 계정·사건 DB 요구사항을 혼동하지 마세요.
