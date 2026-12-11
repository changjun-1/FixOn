# FixOn 구현 아키텍처

```mermaid
flowchart TB
    B["브라우저 · Nunjucks HTML / CSS / JavaScript"]
    E["Express · app.js"]
    P["routes/index.js · 화면 렌더링"]
    A["세션 인증 · 관리자 검사 · CSRF"]
    B -->|화면 요청| E
    E --> P
    B -->|Fetch · JSON · 세션 쿠키| A
    A --> R["report.js · 신고 API 9개"]
    A --> F["facility.js · 시설 API 7개"]
    A --> C["category.js · 분류 API 7개"]
    A --> W["workOrder.js · 정비 API 8개"]
    A --> U["user.js · 회원 6개 + CSRF 보조 1개"]
    R & F & C & W & U --> M["Sequelize 모델 · models/"]
    R & F & C & W --> H["routes/helpers.js · 공통 조회·권한·이력"]
    H --> M
    B --> O["routes/auth.js + passport/ · 인증 전략"]
    O --> M
    M --> D[("MySQL · sample")]
```

Express와 Nunjucks, Sequelize 모델을 사용하는 수업 기본 구조다. 화면과 API는 한 서버에서 제공한다. 회원 라우터를 제외한 업무 라우터는 4개, 업무 API는 31개다.

수업 예제 대비 추가한 것은 업무 모델·라우터·화면, 세션 로그인, 관리자 권한, CSRF 검증, 입력 검증, 상태 전이, 트랜잭션이다. 교수님처럼 app.js에서 서버를 실행하고 Express 앱을 내보낸다. require.main 검사로 다른 모듈에서 가져올 때는 포트를 열지 않는다.


라우터별 전체 목록은 [API_SPEC.md](API_SPEC.md), 테이블 관계·상태 규칙은 [ERD.md](ERD.md)를 참고한다.


## 역할 분리

- app.js에서 Express 앱을 한 번 만들고 라우터를 직접 연결한다. 서버 실행과 DB 준비는 앱을 직접 시작할 때 수행한다.
- models/index.js가 모델의 init을 호출한 뒤 associate를 호출하고, DB와 모델을 내보낸다.
- passport/index.js가 회원 ID 직렬화·역직렬화와 local/kakao 전략을 등록한다.
- routes/auth.js가 인증 요청을 받고 각 업무 파일은 Router 객체를 직접 내보낸다. 라우터는 models/index.js에 등록된 공통 모델을 사용한다.
- 로그인·가입·로그아웃 화면은 HTML 폼과 서버 리다이렉트를 사용한다. 업무 목록과 관리 화면은 기존 JSON API로 데이터를 갱신한다.
- routes/workOrder.js에 정비 API와 그 라우터에서만 사용하는 상태 전이, 행 잠금, 재고 처리를 둔다.
- routes/facility.js에 시설 API와 같은 시설·분류의 고장 현황 및 재신고 조회를 둔다.
- routes/helpers.js에 라우터들이 공유하는 권한, 조회, 페이지네이션, 이력 기록을 둔다. 이력에는 업무 필드만 저장한다.
- test/api.js는 업무별 HTTP 테스트를, test/unit.js는 모델과 앱 초기화 테스트를 담는다. Mocha·Chai와 Supertest를 사용한다.
- public/js/manage-view.js는 공통 폼 도구, manage-forms.js는 기능별 입력 폼,
  manage-tables.js는 목록 표시, manage.js는 조회·이벤트·저장 흐름을 담당한다.
- 담당자 배정은 실제 정비 수행자를 기록하는 기능이다. 일반 회원에게 관리자 작업 권한을 부여하지 않는다.

로그인 성공 시 Passport가 세션 ID를 교체하고 `session.passport.user`에 회원 ID를 저장한다. 이후 Passport 역직렬화가 users에서 공개 회원 필드만 조회한다. 기존 수동 세션은 재로그인이 필요하며 업무 데이터는 유지된다.
