# FixOn API 명세

## 공통 규칙

- 기본 URL: http://localhost:3000
- JSON 요청·응답, UTF-8. 로그인은 express-session 쿠키(fixon.sid).
- 변경 요청은 X-CSRF-Token 필수. GET /api/users/csrf로 얻고 로그인 성공 후 새 토큰으로 교체한다.
- 모든 업무 API는 로그인 필요. 관리자 API는 현재 회원 역할이 ADMIN이어야 한다.
- 단일 데이터 응답은 객체, 목록은 아래 구조다. 회원 목록만 페이지네이션 없는 {data:[]}다.
- page 기본 0, size 기본 10·최대 100, sort=newest(기본) 또는 oldest.
- Path의 :id는 1 이상 정수. 회원·담당자 ID는 문자열이다.
- *는 필수, ?는 선택. 수정 요청은 최소 하나의 허용 필드를 전달한다. 서버는 허용 필드만 저장한다.
- 400 입력 오류, 401 미로그인·로그인 실패, 403 권한·CSRF 오류, 404 대상 없음, 409 중복·참조·상태 충돌, 429 로그인 시도 제한, 500 내부 오류. 응답의 `X-Request-Id`로 요청을 식별한다.
- 204는 응답 본문이 없다. 오류 본문에는 `error` 메시지가 들어가고, 아래에 명시된 업무 충돌에는 `code` 및 해당하는 경우 `details`가 추가된다. 비밀번호·해시·세션 비밀값은 응답하지 않는다.

```json
{"data":[{"id":1}],"pagination":{"page":0,"size":10,"total":1,"totalPages":1}}
```

## 입력값

| 필드 | 규칙 |
|---|---|
| title | 공백 제외 1~150자 |
| 신고 description | 공백 제외 1~10000자 |
| 시설 name/building/room | 각각 1~100자 |
| facilityType | 1~40자 문자열 |
| 분류 code | 1~40자, 대문자로 시작, 대문자·숫자·밑줄, UNIQUE |
| 분류 name | 1~100자 |
| 시설·분류 description | 제공 시 1~5000자 |
| active | JSON Boolean |
| priority | LOW, NORMAL, HIGH, URGENT |
| imageUrl | null·빈 문자열 또는 1000자 이하 HTTP/HTTPS URL |
| facilityId/categoryId | 존재하고 활성인 항목 |
| reportId | 존재하는 신고, 정비 작업 중복 불가 |
| dueAt | 날짜 문자열, 화면은 ISO 8601 UTC 전송 권장 |
| resolutionNote | 제공 시 1~10000자, 완료 시 필수 |
| assigneeId | 존재하는 회원 ID |

신규 신고의 userId·status·id·시각은 서버에서 정한다. 상태·참조 제한과 트랜잭션 상세는 ERD.md를 따른다.

## 신고 관리 — 9개

| Method | Endpoint | 기능 | 권한 | 성공 |
|---|---|---|---|---|
| GET | /api/reports | 신고 목록·검색 | 로그인, 일반 회원은 본인 데이터 | 200 목록 |
| POST | /api/reports | 신고 등록 | 로그인 | 201 신고 |
| GET | /api/reports/stats | 신고 통계 | 로그인, 일반 회원은 본인 데이터 | 200 통계 |
| GET | /api/reports/:id/history | 처리 이력·페이지네이션 | 본인 또는 관리자 | 200 목록 |
| GET | /api/reports/:id | 신고 상세 | 본인 또는 관리자 | 200 신고 + Facility + Category + WorkOrder |
| PATCH | /api/reports/:id | 신고 수정 | 본인(REPORTED) 또는 관리자 | 200 수정 신고 |
| DELETE | /api/reports/:id | 신고 삭제 | 본인(REPORTED) 또는 관리자 | 204 본문 없음 |
| PATCH | /api/reports/:id/status | 신고 상태 | 관리자 | 200 수정 신고 |
| PATCH | /api/reports/:id/priority | 우선순위 변경 | 관리자 | 200 수정 신고 |

### GET /api/reports

신고 목록·검색. 인증·권한: 로그인, 일반 회원은 본인 데이터.

- Path: 없음
- Query: keyword, facilityId, categoryId, status, priority, page, size, sort
- Body: 없음
- 성공: 200 목록
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### POST /api/reports

신고 등록. 인증·권한: 로그인.

- Path: 없음
- Query: 없음
- Body: facilityId*, categoryId*, title*, description*, priority?, imageUrl?
- 성공: 201 신고
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/reports/stats

신고 통계. 인증·권한: 로그인, 일반 회원은 본인 데이터.

- Path: 없음
- Query: 없음
- Body: 없음
- 성공: 200 통계
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### GET /api/reports/:id

신고 상세. 인증·권한: 본인 또는 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 200 신고 + Facility + Category + WorkOrder
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### PATCH /api/reports/:id

신고 수정. 인증·권한: 본인(REPORTED) 또는 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: title?, description?, facilityId?, categoryId?, imageUrl?
- 성공: 200 수정 신고
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### DELETE /api/reports/:id

신고 삭제. 작성자는 접수 상태에서만 삭제할 수 있다. 관리자는 신고와 연결된 작업을 목록에서 함께 숨기며, 처리 이력과 재고 기록은 DB에 보존한다.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 204 본문 없음
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### PATCH /api/reports/:id/status

신고 상태. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: status*
- 성공: 200 수정 신고
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### PATCH /api/reports/:id/priority

우선순위 변경. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: priority*
- 성공: 200 수정 신고
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

## 시설 관리 — 7개

| Method | Endpoint | 기능 | 권한 | 성공 |
|---|---|---|---|---|
| GET | /api/facilities | 시설 목록 | 로그인 | 200 목록 |
| POST | /api/facilities | 시설 등록 | 관리자 | 201 시설 |
| GET | /api/facilities/:id | 시설 상세 | 로그인 | 200 시설 |
| PATCH | /api/facilities/:id | 시설 수정 | 관리자 | 200 수정 시설 |
| DELETE | /api/facilities/:id | 시설 삭제 | 관리자 | 204 본문 없음 |
| GET | /api/facilities/:id/reports | 시설별 신고 | 로그인, 일반 회원은 본인 신고 | 200 신고 목록 |
| GET | /api/facilities/:id/maintenance-history | 시설 정비 이력 | 로그인, 일반 회원은 본인 신고의 작업 | 200 작업 목록 + Report |

### GET /api/facilities

시설 목록. 인증·권한: 로그인.

- Path: 없음
- Query: keyword 또는 name, building, room, facilityType, active, page, size, sort
- Body: 없음
- 성공: 200 목록
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### POST /api/facilities

시설 등록. 인증·권한: 관리자.

- Path: 없음
- Query: 없음
- Body: name*, building*, room*, facilityType*, description?, active?
- 성공: 201 시설
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/facilities/:id

시설 상세. 인증·권한: 로그인.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 200 시설
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### PATCH /api/facilities/:id

시설 수정. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: name?, building?, room?, facilityType?, description?, active?
- 미해결 신고나 미완료 정비가 있으면 `active: false` 요청에 409 `FACILITY_HAS_OPEN_WORK`를 반환한다. `details.openReports`와 `details.openWorkOrders`는 각각 남은 건수다.
- 신고를 등록하거나 시설·분류를 변경할 때 선택한 대상이 비활성이면 409 `FACILITY_INACTIVE` 또는 `CATEGORY_INACTIVE`를 반환한다.
- 성공: 200 수정 시설
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### DELETE /api/facilities/:id

시설 삭제. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 204 본문 없음
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/facilities/:id/reports

시설별 신고. 인증·권한: 로그인, 일반 회원은 본인 신고.

- Path: id (양의 정수)
- Query: page, size, sort
- Body: 없음
- 성공: 200 신고 목록
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### GET /api/facilities/:id/maintenance-history

시설 정비 이력. 인증·권한: 로그인, 일반 회원은 본인 신고의 작업.

- Path: id (양의 정수)
- Query: page, size, sort
- Body: 없음
- 성공: 200 작업 목록 + Report
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

## 고장 분류 관리 — 7개

| Method | Endpoint | 기능 | 권한 | 성공 |
|---|---|---|---|---|
| GET | /api/categories | 분류 목록 | 로그인 | 200 목록 |
| POST | /api/categories | 분류 등록 | 관리자 | 201 분류 |
| GET | /api/categories/:id | 분류 상세 | 로그인 | 200 분류 |
| PATCH | /api/categories/:id | 분류 수정 | 관리자 | 200 수정 분류 |
| DELETE | /api/categories/:id | 분류 삭제 | 관리자 | 204 본문 없음 |
| GET | /api/categories/:id/reports | 분류별 신고 | 로그인, 일반 회원은 본인 신고 | 200 신고 목록 |
| PATCH | /api/categories/:id/active | 분류 활성 변경 | 관리자 | 200 수정 분류 |

### GET /api/categories

분류 목록. 인증·권한: 로그인.

- Path: 없음
- Query: active, page, size, sort
- Body: 없음
- 성공: 200 목록
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### POST /api/categories

분류 등록. 인증·권한: 관리자.

- Path: 없음
- Query: 없음
- Body: code*, name*, description?
- 성공: 201 분류
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/categories/:id

분류 상세. 인증·권한: 로그인.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 200 분류
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### PATCH /api/categories/:id

분류 수정. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: name?, description?
- 성공: 200 수정 분류
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### DELETE /api/categories/:id

분류 삭제. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 204 본문 없음
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/categories/:id/reports

분류별 신고. 인증·권한: 로그인, 일반 회원은 본인 신고.

- Path: id (양의 정수)
- Query: page, size, sort
- Body: 없음
- 성공: 200 신고 목록
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### PATCH /api/categories/:id/active

분류 활성 변경. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: active*
- 성공: 200 수정 분류
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

## 정비 작업 관리 — 8개

| Method | Endpoint | 기능 | 권한 | 성공 |
|---|---|---|---|---|
| GET | /api/work-orders | 작업 목록 | 관리자·배정된 정비 담당자 | 200 목록 + Report/Facility + assignee |
| POST | /api/work-orders | 작업 생성 | 관리자 | 201 작업 |
| GET | /api/work-orders/overdue | 기한 초과 미완료 작업 | 관리자·배정된 정비 담당자 | 200 목록 + Report/Facility + assignee |
| GET | /api/work-orders/summary | 작업 통계 | 관리자·정비 담당자 | 200 통계 |
| GET | /api/work-orders/:id | 작업 상세 | 관리자·배정된 정비 담당자 | 200 작업 + Report/Facility + assignee |
| PATCH | /api/work-orders/:id | 작업 수정·선행 작업 설정·부품 입고 | 관리자 | 200 수정 작업 |
| PATCH | /api/work-orders/:id/status | 작업 진행·제출·검수 | 관리자·배정된 정비 담당자 | 200 수정 작업 |
| PATCH | /api/work-orders/:id/assignee | 담당자 배정 | 관리자 | 200 수정 작업 |

### GET /api/work-orders

작업 목록. 관리자는 전체, 정비 담당자는 본인에게 배정된 작업만 조회한다.

- Path: 없음
- Query: keyword(신고 제목), reportId, facilityId, categoryId, status, assigneeId(관리자), page, size, sort
- Body: 없음
- 성공: 200 목록 + Report/Facility + assignee
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### POST /api/work-orders

작업 생성. 인증·권한: 관리자.

- Path: 없음
- Query: 없음
- Body: reportId*, dueAt*, resolutionNote?
- 성공: 201 작업
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### GET /api/work-orders/overdue

기한 초과 미완료 작업. 관리자는 전체, 정비 담당자는 본인에게 배정된 작업만 조회한다.

- Path: 없음
- Query: page, size, sort
- Body: 없음
- 성공: 200 목록 + Report/Facility + assignee
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### GET /api/work-orders/summary

작업 통계. 관리자는 전체, 정비 담당자는 본인에게 배정된 작업만 조회한다.

- Path: 없음
- Query: 없음
- Body: 없음
- 성공: 200 통계
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### GET /api/work-orders/:id

작업 상세. 관리자는 전체, 정비 담당자는 본인에게 배정된 작업만 조회한다.

- Path: id (양의 정수)
- Query: 없음
- Body: 없음
- 성공: 200 작업 + Report/Facility + assignee
- 오류: 400(쿼리·ID), 401, 403, 대상 지정 시 404

### PATCH /api/work-orders/:id

작업 정보 수정. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: `dueAt?`, `resolutionNote?`, `prerequisiteIds?`, `stockReceipt?: { requestId, code, name, quantity }`
- 관리자가 `{ "archive": true }`만 전송하면 작업을 숨기고 204를 반환한다. 다른 작업이 선행 작업으로 참조하고 있으면 409 `WORK_HAS_DEPENDENTS`를 반환하고 `details.workOrderIds`에 후속 작업 ID를 담는다. 비활성 시설의 신고를 다시 열게 되는 작업 삭제는 409 `FACILITY_INACTIVE`를 반환한다. 삭제 후에도 기존 제출·출고 기록은 보존된다.
- `prerequisiteIds`에 취소된 작업을 지정하면 409 `PREREQUISITE_CANCELLED`를 반환하고 `details.workOrderIds`에 해당 작업 ID를 담는다.
- 입고 요청 번호는 동일한 입고를 다시 보낼 때 재사용한다. 같은 관리자·부품 코드·수량으로 재전송하면 반영은 한 번이며, 같은 번호로 다른 요청을 보내면 409다.
- 입고만 요청하면 작업 상태와 관계없이 처리되며, 해당 작업의 상태나 이력을 바꾸지 않는다.
- 성공: 200 수정 작업
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### PATCH /api/work-orders/:id/status

작업 상태 변경. 배정된 정비 담당자는 시작과 제출을 할 수 있다. 검수·취소·재개는 관리자 권한이 필요하다. 관리자가 대행으로 제출한 경우 같은 관리자는 해당 제출본을 승인할 수 없다.

- Path: id (양의 정수)
- Query: 없음
- Body: `status` 필수. `SUBMITTED`로 제출할 때 `resolutionNote`가 필요하며, `parts: [{ partId, quantity }]`는 이번에 추가로 사용한 수량을 나타낸다.
- 검수할 때는 상세 화면에서 확인한 `submissionId`가 필요하다. `COMPLETED`는 승인, `IN_PROGRESS`는 반려다. 반려할 때는 `comment`가 필요하다.
- 보고 있던 제출본과 현재 검수 대기 제출본이 다르면 409 `STALE_SUBMISSION`을 반환한다. 반려해도 실제 사용한 부품은 재고에 자동 복원되지 않는다.
- 완료 또는 취소되지 않은 후속 작업이 있으면 선행 작업 취소 요청은 409 `WORK_HAS_DEPENDENTS`를 반환하고 `details.workOrderIds`에 해당 후속 작업 ID를 담는다. 비활성 시설의 작업 재개는 409 `FACILITY_INACTIVE`를 반환한다.
- 성공: 200 수정 작업
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

### PATCH /api/work-orders/:id/assignee

담당자 배정. 인증·권한: 관리자.

- Path: id (양의 정수)
- Query: 없음
- Body: `assigneeId` 필수, `supportIds` 선택. 배정 대상은 정비 담당자 계정이어야 한다.
- 성공: 200 수정 작업
- 오류: 400(입력), 401, 403, 참조·대상 없음 시 404, 중복·상태·참조 충돌 시 409

## 회원 API — 업무 라우터 집계 제외

| Method | Endpoint | Body | 권한 | 성공 |
|---|---|---|---|---|
| POST | /api/users/register | id, name, password | 비로그인 가능, CSRF 필수 | 201 {id,name,role} |
| POST | /api/users/login | id, password | 비로그인 가능, CSRF 필수 | 200 {id,name,role,csrfToken} |
| POST | /api/users/logout | 없음 | 로그인·CSRF | 200 {message} |
| GET | /api/users/me | 없음 | 로그인 | 200 {id,name,role} |
| GET | /api/users | 없음 | 관리자 | 200 {data:[{id,name,role}]} |
| PATCH | /api/users | id, role | 관리자 | 200 {id,role} |

추가 보조 API GET /api/users/csrf는 인증 없이 200 {csrfToken}을 반환한다. 회원 업무 API 6개와 별개인 보안 토큰 발급 API다. 업무 31개, 회원 기능 6개와 보조 1개를 합쳐 JSON API는 38개다. 카카오 인증 시작·콜백은 별도로 집계한다.

회원 가입 id는 영문·숫자·밑줄·점·@·하이픈으로 3~100자, name은 1~40자다. 비밀번호는 8자 이상, 문자열 72자 및 UTF-8 72바이트 이하로 검증한다. 요청의 ADMIN 역할은 무시하고 USER로 가입한다. 중복 ID는 409, 잘못된 로그인은 401이다.

## 요청·응답 예시

### 신고 등록

```http
POST /api/reports
Content-Type: application/json
X-CSRF-Token: (현재 세션 토큰)
Cookie: fixon.sid=(로그인 쿠키)

{"facilityId":1,"categoryId":1,"title":"조명 고장","description":"불이 켜지지 않습니다.","priority":"NORMAL"}
```

201 응답 예시 (ID와 시각은 실제 DB에서 생성):

```json
{"id":2,"facilityId":1,"categoryId":1,"userId":"student","title":"조명 고장","description":"불이 켜지지 않습니다.","priority":"NORMAL","status":"REPORTED","imageUrl":null,"createdAt":"2026-10-31T05:00:00.000Z","updatedAt":"2026-10-31T05:00:00.000Z"}
```

### 작업 제출 후 승인

```json
{"status":"SUBMITTED","resolutionNote":"전원 케이블 교체 후 정상 작동 확인","parts":[{"partId":3,"quantity":1}]}
```

배정된 정비 담당자가 `PATCH /api/work-orders/1/status`에 제출한다. 관리자는 `GET /api/work-orders/1`에서 검수할 제출본을 확인하고 같은 상태 변경 주소에 아래 요청을 보낸다. 취소되지 않은 작업이 하나 이상 있고 모두 완료됐을 때 신고가 `RESOLVED`로 바뀐다.

```json
{"status":"COMPLETED","submissionId":7}
```

### 통계 응답

신고: {total, REPORTED, CONFIRMED, IN_PROGRESS, RESOLVED, REJECTED, urgent}

작업: {total, OPEN, ASSIGNED, IN_PROGRESS, SUBMITTED, COMPLETED, CANCELLED, overdue, parts}

통계 값은 DB 조회 결과로 계산하며 하드코딩하지 않는다. 기한 초과는 현재 시각보다 dueAt이 빠르고 COMPLETED·CANCELLED가 아닌 작업이다.

### 관계 포함 응답

- 신고 목록: 신고 필드 + Facility(시설 객체) + Category(분류 객체)
- 신고 상세: 위 필드 + `WorkOrders` 배열과 호환용 첫 작업 `WorkOrder`. 관리자 응답의 `recentFacilityMaintenance`에는 같은 시설의 다른 신고에서 완료된 작업을 최근순으로 최대 3건 포함한다. 관리자와 해당 작업에 배정된 정비 담당자는 전체 작업 관계를, 나머지 신고 작성자는 작업 상태와 승인된 결과를 조회한다.
- 정비 목록: 작업, 신고·시설·고장 분류, 전체 배정 인원, 선행 작업. 검색 조건과 담당자 범위는 SQL 조인에 적용한다. 정비 상세: 목록 필드에 사용 부품, 제출본, 검수 이력을 포함한다. `submissions[].stockMovements`에서 각 제출 시 출고된 부품과 수량을 확인할 수 있다. 연결 정보가 없는 기존 출고는 작업별 누적 사용량에 남는다.
- 시설 정비 이력: 작업 필드 + 원래 신고 제목·시설·고장 분류. 시설별·분류별 신고 목록은 시설·분류 객체와 신고 상태를 반환한다.
- 시설 정비 이력의 `recurrence.periodDays`는 30이다. `recurrence.categories`에는 최근 30일 신고가 있는 분류별 신고 건수, 같은 기간 미해결 신고 건수, 같은 시설·분류에서 조회 권한이 있는 전체 기록 중 가장 최근에 완료된 작업이 포함된다. 이 요약은 작업 목록의 페이지와 무관하다.
- `recurrence.categories[].latestRepeatReport`에는 최근 30일 동안 같은 시설·분류의 별도 신고가 정비 완료 후 접수된 가장 최근 사례와 직전 완료 작업이 포함된다. 반려된 신고는 재신고 집계에서 제외하며 경과일은 완료 시각부터 24시간 단위로 계산한다. 조회 권한이 있는 기록만 연결하고 해당 사례가 없으면 `null`을 반환한다.
- `GET /api/reports`의 `workProgress`는 신고별 `total`, `completed`, `overdue`를 반환한다. 취소·삭제 처리된 작업은 제외하며, 작업이 없는 신고는 모두 0이다. 기한 초과 기준은 정비 집계 및 기한 초과 목록과 같다.
- `GET /api/work-orders/:id`의 `dependents`에는 현재 작업을 선행 조건으로 참조하는 작업의 ID·상태·기한이 포함된다. 정비 담당자에게는 본인이 배정된 후속 작업만 반환한다.
- 정비 상세의 `submissions[].review`는 해당 제출본의 검수 결과와 검수자를 담는다. 검수 대기 중에는 `null`이다. 기존 `reviews` 배열은 제출본 연결 정보가 없는 과거 검수까지 포함한다.

API 주소의 숫자는 실제 생성된 ID로 바꿔 사용한다. 예시 응답은 형태 설명이며 실제 테스트 결과를 대신하지 않는다.


## 처리 이력

`GET /api/reports/:id/history?page=0&size=20&sort=newest`

기존 목록 응답 구조를 사용합니다. actorId·actorName은 실제 로그인 사용자에서 결정하며
요청 본문으로 지정할 수 없습니다. action은 신고 접수·수정·상태·우선순위,
정비 생성·수정·배정·상태 변경을 구분합니다. before·after에 변경 전후 상태를 기록하고,
정비 기록은 workOrderId·담당자·처리 기한·처리 결과를 포함합니다.
정렬 시 같은 시각의 기록은 ID로 순서를 결정합니다. 타인 신고는 403, 미로그인은 401입니다.

## 소셜 로그인

- `GET /auth/kakao`: 카카오 인증 화면으로 리다이렉트
- `GET /auth/kakao/callback`: state 검사·토큰 교환·회원 조회/생성·세션 재발급
- 키 미설정·취소·실패 시 로그인 화면에 안전한 안내를 표시합니다.
- callback의 GET 요청은 세션에 저장한 일회용 state로 검증합니다.
- 설정 방법과 계정 분리 정책은 SOCIAL_LOGIN.md를 참고합니다.


## 일반 로그인·로그아웃 경로

`POST /auth/login`, `POST /auth/logout`을 제공합니다. 요청·응답·CSRF 규칙은 기존
`/api/users/login`, `/api/users/logout`과 같습니다. 기존 경로도 동일 처리기를 사용해 화면 호환을 유지합니다.
로그아웃은 데이터를 변경하므로 GET 경로는 제공하지 않습니다.

HTML 화면의 로그인·회원가입·로그아웃 폼은 `form=html`과 숨겨진 `_csrf` 값을 함께 제출합니다. 폼 성공 시 서버가 각각 대시보드, 가입 완료 안내가 있는 로그인 화면, 로그인 화면으로 이동시킵니다. JSON API 호출은 `X-CSRF-Token`과 기존 JSON 응답을 사용합니다.
