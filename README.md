# FixOn — 시설 고장 신고 및 정비 관리

로컬 MySQL을 사용하는 프로젝트입니다. `npm start`로 서버를 실행한 뒤 http://localhost:3000 에서 사용합니다.

교수님 수업의 Express·Nunjucks·Sequelize·MySQL 구조를 바탕으로 만든 웹 프로젝트입니다. 별도 React 서버 없이 Express 한 서버에서 화면과 JSON API를 제공합니다.

## 구현 범위

- 세션 기반 가입·로그인·로그아웃, bcrypt 비밀번호 해시
- 카카오 로그인과 최초 로그인 시 일반 계정 자동 생성
- 신고 상세 처리 이력: 처리자·시각·변경 전후 상태·배정·처리 결과
- 신고 9개·시설 7개·분류 7개·정비 작업 8개: 업무 라우터 4개, API 31개
- 일반 사용자 본인 신고 관리, 관리자 전체 업무 관리
- 검색·페이지네이션·통계·활성 변경·기한 초과 조회
- 정비 담당자 배정, 상태 전이 검증, 작업 완료와 신고 완료의 트랜잭션 동기화
- 라우터별 실제 MySQL API 테스트 및 화면 렌더링 테스트

## 준비 사항

- Node.js 22 이상 (검증 환경: Node.js 24.21.0, npm 11.19.0)
- MySQL Server 8.0 또는 8.4 계열 (실제 검증: MySQL 8.4.13)
- 선택: MySQL Workbench

**Workbench는 DB 관리 도구이고 MySQL Server는 데이터를 보관하는 서버입니다. Workbench만 설치되어 있으면 앱이 실행되지 않습니다.** MySQL Server도 준비하고 실행해야 합니다.

공식 다운로드: [MySQL Community Server](https://dev.mysql.com/downloads/mysql/), [Windows 설치 안내](https://dev.mysql.com/doc/refman/8.4/en/windows-installation.html).

## 설치 및 실행 — PowerShell

압축을 풀고 프로젝트 폴더에서 실행합니다.

```powershell
npm ci
Copy-Item .env.example .env
```

MySQL 관리자 계정으로 `config/create-databases.sql`을 실행합니다. 과제 실행용 DB `sample`과 앱 전용 계정을 준비합니다.

이미 같은 이름의 계정이 있으면 SQL의 CREATE USER IF NOT EXISTS는 비밀번호를 바꾸지 않습니다. 기존 계정의 비밀번호가 다르면 로컬 MySQL 관리자로 계정 설정을 확인하세요.

`.env`의 값을 실제 환경에 맞춥니다.

```dotenv
PORT=3000
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=fixon_user
DB_PASSWORD=1234
TEST_DB_NAME=fixon_test
SECRET=32자이상의임의문자열로변경하세요_개발용
SEED_ADMIN_PASSWORD=1234
SEED_USER_PASSWORD=1234
```

```powershell
npm run seed
npm start
```

[http://localhost:3000](http://localhost:3000)을 엽니다. seed는 기본 테이블·계정·시설·분류·신고를 준비하며, 반복 실행 시 같은 시연 데이터를 중복 생성하지 않도록 구성했습니다. 기존 계정 비밀번호는 덮어쓰지 않습니다.

| 계정 | 아이디 | seed 기본 비밀번호 | 역할 |
|---|---|---|---|
| 관리자 | admin | 1234 | ADMIN |
| 학생 | student | 1234 | USER |

위 비밀번호는 로컬 시연용입니다. 실제 사용자 서비스용으로 사용하지 마세요.

## 명령

| 명령 | 역할 |
|---|---|
| npm start | 서버 실행 |
| npm run dev | nodemon 개발 실행 |
| npm run seed | 테이블·시연 데이터 준비 |
| npm test | 실제 MySQL 테스트 DB에서 테스트 순차 실행 |
| npm run check | 전체 JavaScript 구문 검사 |

Nunjucks 화면을 사용하므로 프런트엔드 빌드 명령은 필요하지 않습니다.

## 화면 사용 순서

1. student 로그인 → 고장 신고 → 새로 등록 → 시설·분류·고장 내용 입력
2. admin 로그인 → 신고 목록에서 작업 생성 → 처리 기한 입력
3. 관리자 회원 목록에서 작업 담당자에게 정비 담당자 권한 부여 → 정비 작업에서 담당자 배정
4. 정비 담당자로 로그인 → 배정된 작업을 시작하고 처리 결과 제출
5. 관리자로 로그인 → 제출본 검수 → 승인 또는 반려
6. 신고 상세에서 진행 상황과 승인된 처리 결과 확인

시설과 분류의 등록·수정·삭제는 관리자만 가능합니다. 일반 사용자는 본인 신고만 조회하고 REPORTED 상태에서 수정·삭제할 수 있습니다. 관리자가 회원 목록에서 정비 담당자 권한을 부여하면, 담당자는 배정된 작업을 진행하고 결과를 제출할 수 있습니다. 검수는 관리자가 수행합니다.

## 테스트

업무 라우터는 4개이며 API는 총 31개입니다. 인증과 회원 관리 라우터는 이 개수에서 제외합니다.

| 업무 라우터 | API 수 | 대표 검증 | 테스트 |
|---|---:|---|---|
| `/api/reports` | 9 | 신고 등록과 DB 저장 | `API Test: [신고]` |
| `/api/facilities` | 7 | 시설별 정비 이력과 열람 범위 | `API Test: [시설]` |
| `/api/categories` | 7 | 사용 중인 분류 삭제 제한과 연결 신고 유지 | `API Test: [고장 분류]` |
| `/api/work-orders` | 8 | 작업 제출·검수와 신고 해결 상태 연동 | `API Test: [정비 작업]` |

API 테스트는 [test/api.js](test/api.js), 단위 테스트는 [test/unit.js](test/unit.js)에 있습니다. Mocha가 테스트를 실행하고, Chai가 결과를 검증하며, Supertest가 Express 앱에 요청을 보냅니다.

자동화 테스트를 실행할 때만 기본 설치 후 MySQL 관리자 계정으로 `config/create-test-database.sql`을 실행해 테스트 DB와 권한을 준비합니다.

```powershell
npm test
```

테스트는 **fixon_test의 테이블을 초기화**합니다. 이 DB에는 실제 데이터를 저장하지 마세요. NODE_ENV와 DB 이름을 검사한 후에만 초기화하며 서비스용 sample DB는 초기화하지 않습니다. 각 테스트는 독립된 기본 데이터를 준비하고 API 응답과 실제 DB 상태를 검증합니다. 로그인 쿠키와 CSRF 토큰도 실제 절차로 전달합니다.


## 프로젝트 구조

```text
fixon/
├── app.js                  # 교수님처럼 앱 구성·DB 연결·실행·앱 내보내기
├── config/
│   ├── config.json         # 환경별 DB 기본 설정 (비밀번호 없음)
│   ├── config.js           # .env 접속 정보 결합
│   └── ...                 # DB 준비·마이그레이션·시연 데이터
├── models/                 # Model 클래스: static init · static associate
├── passport/
│   ├── index.js            # serializeUser · deserializeUser · 전략 등록
│   ├── local.js            # 아이디·비밀번호 로그인
│   ├── kakao.js            # 카카오 로그인
│   ├── social.js           # 공통 state 검증·소셜 회원 처리
│   └── ...                 # 로그인 제한과 세션 처리
├── routes/
│   ├── auth.js             # 로그인·로그아웃·소셜 콜백
│   ├── user.js             # 회원가입·조회, 기존 인증 API 호환
│   ├── index.js            # 화면 라우터
│   └── ...                 # 업무 라우터와 권한·정비·재고 보조 모듈
├── public/                 # CSS와 브라우저 JavaScript
├── views/                  # Nunjucks 화면
├── test/                   # 단위·인증·업무 API·화면 테스트
└── docs/                   # 구조 비교·API·ERD·테스트·시연 안내
```

업무 라우터는 Sequelize 모델을 조회합니다. 정비 상태 변경과 이력 저장은 routes/의 업무 보조 모듈에 둡니다. 공통 권한 검사와 입력·조회 함수는 routes/helpers.js에서 제공합니다. 관리 화면은 공통 뷰 도구·입력 폼·표 렌더링·이벤트 처리 파일로 나눴습니다.

## API 요청 예시

로그인 후 브라우저 개발자 도구에서 같은 출처로 실행하는 예시입니다. 실제 화면은 public/js/api.js를 통해 동일한 방식으로 호출합니다.

```javascript
const { csrfToken } = await fetch('/api/users/csrf').then(r => r.json());
const response = await fetch('/api/reports', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
  body: JSON.stringify({ facilityId: 1, categoryId: 1,
    title: '조명 고장', description: '불이 켜지지 않습니다.', priority: 'NORMAL' })
});
console.log(response.status, await response.json());
```

실제 시설·분류 ID를 사용하세요. 가입·로그인을 포함한 모든 변경 요청에는 먼저 세션에 맞는 CSRF 토큰이 필요합니다. 로그인 후에는 응답의 새 토큰을 사용합니다.

## 자주 발생하는 문제

| 증상 | 확인·해결 |
|---|---|
| ECONNREFUSED | MySQL Server 실행 여부와 DB_PORT 확인 |
| Access denied | DB_USER·DB_PASSWORD·계정 접속 호스트·권한 확인 |
| Unknown database | Workbench에서 DB 준비 SQL 실행 |
| SECRET 오류 | .env의 SECRET을 32자 이상으로 설정 |
| 403 보안 토큰 오류 | 페이지 새로고침, 세션 쿠키·X-CSRF-Token 확인 |
| 409 삭제 오류 | 연결 신고·정비 기록 확인, 시설·분류는 비활성화 활용 |
| 테스트 안전 검사 실패 | TEST_DB_NAME=fixon_test 확인 |
| EADDRINUSE | 기존 앱 종료 또는 PORT 변경 |
| 테이블 구조를 바꿨는데 반영 안 됨 | sync(force:false)는 스키마 마이그레이션이 아님. 데이터 보존 후 변경 SQL 작성 |

## 제출

- 프로젝트와 별도로 지정 양식 보고서 PDF를 제출해야 합니다.
- 제공되지 않은 실제 회의 사진과 팀 정보는 팀이 직접 입력해야 합니다.
- 제출용 ZIP에는 node_modules, .env, 실제 DB 파일·접속 비밀번호를 넣지 않습니다.
- package.json, package-lock.json, .env.example, DB 준비 SQL은 포함합니다.
- 압축 파일을 다시 풀어 npm ci로 복원할 수 있습니다.

현재 구성은 로컬 대학 과제 시연용입니다. 세션은 메모리에 저장하므로 Node 서버 재시작 시 로그아웃되지만, MySQL의 신고·시설 데이터는 유지됩니다. 작업 사진은 업로드 대신 선택적 HTTP/HTTPS 이미지 URL 입력 방식입니다.


## 소셜 로그인 및 처리 이력

카카오 앱 키 발급과 Redirect URI 등록은 [소셜 로그인 설정](docs/SOCIAL_LOGIN.md)을 따릅니다.
일반·카카오 계정은 각각 별개이며 자동으로 연결하지 않습니다.

서버는 시작할 때 기존 테이블과 업무 데이터를 보존하면서 필요한 DB 변경을 적용합니다.
이력 도입 전 기록은 소급 생성하지 않으며, 이후 앱 API에서 수행한 변경부터 저장합니다.
신고와 이력은 같은 트랜잭션으로 저장되며 이력 저장 실패 시 업무 변경도 롤백합니다.
신고 작성자와 관리자만 이력을 조회할 수 있고, 이력을 수정하는 API는 제공하지 않습니다.
관리자가 신고나 작업을 삭제하면 목록에서 숨기고 처리 이력과 재고 기록은 보존합니다. 작성자가 접수 상태의 본인 신고를 삭제하면 연결된 신고 이력도 삭제됩니다.

제출 전 시연 순서와 질문 답변은 [심사 시연 안내](docs/DEMO_GUIDE.md)를 참고하세요.

일반 로그인은 두 로그인 주소를 합쳐 IP당 10분 구간에 20회까지 허용합니다.
`node config/cleanup-login-attempts.js`를 실행하면 만료된 로그인 제한 기록을 정리할 수 있습니다.
