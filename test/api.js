process.env.NODE_ENV = "test";
require("dotenv").config({ quiet: true });
process.env.SECRET = process.env.SECRET || "fixon-test-only-secret-at-least-32-characters";

const { expect } = require("chai");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { Op } = require("sequelize");
const request = require("supertest");
const bcrypt = require("bcrypt");
const app = require("../app");
const db = require("../models");

function suite({ technicians = false } = {}) {
    const ctx = { app, db };
    before(async () => {
        if (
            process.env.NODE_ENV !== "test" ||
            process.env.TEST_DB_NAME !== "fixon_test" ||
            process.env.DB_NAME === "fixon_test"
        )
            throw new Error(
                "안전 검사 실패: TEST_DB_NAME=fixon_test, DB_NAME은 별도 이름으로 설정하세요.",
            );
        await ctx.db.sequelize.authenticate();
    });
    beforeEach(async () => {
        // The database name is checked before destructive test-only synchronization.
        if (ctx.db.sequelize.getDatabaseName() !== "fixon_test")
            throw new Error("테스트 DB가 아닙니다.");
        await ctx.db.sequelize.sync({ force: true });
        const password = await bcrypt.hash("Password123!", 4);
        await ctx.db.User.bulkCreate([
            { id: "admin", name: "관리자", role: "ADMIN", password },
            { id: "student", name: "학생", role: technicians ? "TECHNICIAN" : "USER", password },
            { id: "other", name: "다른 학생", role: technicians ? "TECHNICIAN" : "USER", password },
        ]);
        ctx.facility = await ctx.db.Facility.create({
            name: "프로젝터",
            building: "본관",
            room: "301",
            facilityType: "AV_EQUIPMENT",
        });
        ctx.category = await ctx.db.Category.create({
            code: "AV",
            name: "영상 장비",
        });
        ctx.report = await ctx.db.Report.create({
            title: "프로젝터 고장",
            description: "전원 불량",
            userId: "student",
            facilityId: ctx.facility.id,
            categoryId: ctx.category.id,
        });
        ctx.admin = await client("admin");
        ctx.student = await client("student");
        ctx.other = await client("other");
        ctx.anonymous = await client();
        async function client(user) {
            const agent = request.agent(ctx.app);
            let token = (await agent.get("/api/users/csrf")).body.csrfToken;
            if (user) {
                const response = await agent
                    .post("/api/users/login")
                    .set("X-CSRF-Token", token)
                    .send({ id: user, password: "Password123!" });
                if (response.status !== 200) throw new Error("테스트 로그인 실패");
                token = response.body.csrfToken;
            }
            return {
                get: (url) => agent.get(url),
                post: (url, data) => agent.post(url).set("X-CSRF-Token", token).send(data),
                patch: (url, data) => agent.patch(url).set("X-CSRF-Token", token).send(data),
                delete: (url) => agent.delete(url).set("X-CSRF-Token", token),
            };
        }
    });
    afterEach(async () => {
        if (ctx.app) await new Promise((resolve) => ctx.app.locals.sessionStore.clear(resolve));
    });
    return ctx;
}

after(async () => db.sequelize.close());

function expectShape(actual, expected) {
    if (Array.isArray(expected)) {
        expect(actual).to.be.an("array").with.lengthOf(expected.length);
        expected.forEach((item, index) => expectShape(actual[index], item));
    } else if (expected !== null && typeof expected === "object") {
        expect(actual).to.be.an("object");
        for (const [key, value] of Object.entries(expected)) {
            expect(actual).to.have.property(key);
            expectShape(actual[key], value);
        }
    } else {
        expect(actual).to.deep.equal(expected);
    }
}

describe("API Test: [인증]", () => {
    const context = suite();

    it("브라우저 폼으로 회원 가입·로그인·로그아웃을 처리한다", async () => {
        const agent = request.agent(app);
        async function token(path) {
            const page = await agent.get(path).expect(200);
            return page.text.match(/name="_csrf" value="([^"\s]+)"/)[1];
        }
        const registerToken = await token("/register");
        await agent.post("/api/users/register").type("form").send({
            form: "html", _csrf: registerToken, id: "form-student",
            name: "폼 가입 학생", password: "Password123!",
        }).expect(302).expect("Location", "/login?registered=1");
        await agent.post("/auth/login").type("form").send({
            form: "html", _csrf: "invalid", id: "form-student", password: "Password123!",
        }).expect(403).expect("Content-Type", /html/);
        const loginToken = await token("/login");
        await agent.post("/auth/login").type("form").send({
            form: "html", _csrf: loginToken, id: "form-student", password: "wrong-password",
        }).expect(401).expect("Content-Type", /html/);
        await agent.post("/auth/login").type("form").send({
            form: "html", _csrf: loginToken, id: "form-student", password: "Password123!",
        }).expect(302).expect("Location", "/");
        const logoutToken = await token("/");
        await agent.post("/auth/logout").type("form").send({
            form: "html", _csrf: logoutToken,
        }).expect(302).expect("Location", "/login");
        await agent.get("/api/users/me").expect(401);
    });

    it("/auth 로그인은 Passport 세션을 생성하고 새 CSRF로 로그아웃한다", async () => {
        const agent = request.agent(context.app);
        const before = (await agent.get("/api/users/csrf")).body.csrfToken;
        const response = await agent.post("/auth/login").set("X-CSRF-Token", before)
            .send({ id: "student", password: "Password123!" });
        expect(response.status).to.equal(200);
        expect(response.body.csrfToken).not.to.equal(before);
        expect(response.body.password).to.be.undefined;
        expect((await agent.get("/api/users/me")).body).to.deep.equal({ id: "student", name: "학생", role: "USER" });
        expect((await agent.post("/auth/logout").set("X-CSRF-Token", before)).status).to.equal(403);
        expect((await agent.post("/auth/logout").set("X-CSRF-Token", response.body.csrfToken)).status).to.equal(200);
        expect((await agent.get("/api/users/me")).status).to.equal(401);
    });

    it("Passport 역직렬화는 삭제된 회원의 세션을 로그인으로 인정하지 않는다", async () => {
        const agent = request.agent(context.app);
        const csrfToken = (await agent.get("/api/users/csrf")).body.csrfToken;
        expect((await agent.post("/auth/login").set("X-CSRF-Token", csrfToken)
            .send({ id: "other", password: "Password123!" })).status).to.equal(200);
        await context.db.User.destroy({ where: { id: "other" } });
        expect((await agent.get("/api/users/me")).status).to.equal(401);
    });

    it("로그인 제한은 두 로그인 주소와 여러 서버에서 공유된다", async () => {
        const agents = [request.agent(context.app), request.agent(createServer(context.app))];
        const tokens = await Promise.all(agents.map(async (agent) => (await agent.get("/api/users/csrf")).body.csrfToken));
        await context.db.LoginAttempt.update({ attempts: 19 }, { where: {} });
        const login = (index, url) => agents[index].post(url).set("X-CSRF-Token", tokens[index])
            .send({ id: "student", password: "wrong-password" });
        expect((await login(0, "/auth/login")).status).to.equal(401);
        const blocked = await login(1, "/api/users/login");
        expect(blocked.status).to.equal(429);
        expect(Number(blocked.headers["retry-after"])).to.be.greaterThan(0);
        expect(blocked.headers["x-request-id"]).to.be.ok;
    });
});

describe("API Test: [고장 분류]", () => {
    const c = suite();

    it("활성 고장 분류 목록은 로그인 사용자에게 반환한다", async () => {
        await c.db.Category.create({ code: "OLD", name: "이전 분류", active: false });
        const response = await c.student.get("/api/categories?active=true").expect(200);
        expectShape(response.body.data, [{ id: c.category.id, code: c.category.code, active: true }]);
        expect(response.body.pagination.total).to.equal(1);
    });
    it("관리자 분류 등록·수정·조회", async () => {
        const r = await c.admin.post("/api/categories", {
            code: "NETWORK",
            name: "네트워크",
        });
        expect(r.status).to.equal(201);
        const url = "/api/categories/" + r.body.id;
        expect((await c.admin.patch(url, { name: "통신" })).status).to.equal(200);
        expect((await c.student.get(url)).body.name).to.equal("통신");
    });
    it("중복 분류 코드는 409", async () => {
        expect((await c.admin.post("/api/categories", { code: "AV", name: "중복" })).status).to.equal(409);
    });
    it("없는 분류는 404", async () => {
        expect((await c.student.get("/api/categories/99999")).status).to.equal(404);
    });
    it("사용 중 분류 삭제는 409, 연결 신고는 유지", async () => {
        expect((await c.admin.delete("/api/categories/" + c.category.id)).status).to.equal(409);
        expect(await c.db.Report.count()).to.equal(1);
    });
    it("활성 변경과 비활성 분류 신고 등록 거절", async () => {
        const url = `/api/categories/${c.category.id}/active`;
        expect((await c.admin.patch(url, { active: false })).status).to.equal(200);
        expect(
            (
                await c.student.post("/api/reports", {
                    title: "고장",
                    description: "불량",
                    facilityId: c.facility.id,
                    categoryId: c.category.id,
                })
            ).status,
        ).to.equal(409);
        expect((await c.admin.patch(url, { active: true })).body.active).to.equal(true);
    });
    it("분류별 신고·일반 사용자 수정 제한", async () => {
        const url = `/api/categories/${c.category.id}/reports`;
        const result = await c.student.get(url);
        expect(result.body.data).to.have.lengthOf(1);
        expectShape(result.body.data[0], {
            id: c.report.id, Facility: { id: c.facility.id }, Category: { id: c.category.id },
        });
        expect((await c.other.get(url)).body.data).to.have.lengthOf(0);
        expect((await c.student.get(url + "?status=RESOLVED")).body.data).to.have.lengthOf(0);
        expect(
            (
                await c.student.patch("/api/categories/" + c.category.id, {
                    name: "변경",
                })
            ).status,
        ).to.equal(403);
    });
    it("참조 없는 분류는 삭제 가능", async () => {
        const row = await c.db.Category.create({ code: "EMPTY", name: "미사용" });
        expect((await c.admin.delete("/api/categories/" + row.id)).status).to.equal(204);
    });
});

describe("API Test: [시설]", () => {
    const c = suite();

    it("로그인 사용자는 시설 상세를 조회할 수 있다", async () => {
        const response = await c.student.get(`/api/facilities/${c.facility.id}`).expect(200);
        expectShape(response.body, { id: c.facility.id, name: c.facility.name, room: c.facility.room });
    });
    it("관리자 시설 등록·수정이 DB에 반영된다", async () => {
        const r = await c.admin.post("/api/facilities", {
            name: "냉방기",
            building: "도서관",
            room: "201",
            facilityType: "HVAC",
        });
        expect(r.status).to.equal(201);
        expect((await c.admin.patch("/api/facilities/" + r.body.id, { room: "202" })).status).to.equal(200);
        expect((await c.db.Facility.findByPk(r.body.id)).room).to.equal("202");
    });
    it("시설 검색·필터와 없는 시설 조회", async () => {
        expect(
            (await c.student.get("/api/facilities?building=본관&active=true")).body.pagination.total,
        ).to.equal(1);
        expect((await c.student.get("/api/facilities?building=별관")).body.data).to.have.lengthOf(0);
        expect((await c.student.get("/api/facilities/99999")).status).to.equal(404);
    });
    it("참조 중 시설 삭제는 409", async () => {
        expect((await c.admin.delete("/api/facilities/" + c.facility.id)).status).to.equal(409);
        expect(await c.db.Facility.findByPk(c.facility.id)).not.to.be.null;
    });
    it("시설별 신고 조회와 사용자별 범위", async () => {
        const url = `/api/facilities/${c.facility.id}/reports`;
        expect((await c.student.get(url)).body.data[0].id).to.equal(c.report.id);
        expect((await c.other.get(url)).body.data).to.have.lengthOf(0);
    });
    it("정비 이력에 다른 시설 작업이 섞이지 않는다", async () => {
        await c.db.WorkOrder.create({ reportId: c.report.id, dueAt: new Date() });
        const f = await c.db.Facility.create({
            name: "책상",
            building: "별관",
            room: "1",
            facilityType: "FURNITURE",
        });
        const r = await c.db.Report.create({
            title: "다른 시설",
            description: "고장",
            userId: "student",
            facilityId: f.id,
            categoryId: c.category.id,
        });
        await c.db.WorkOrder.create({ reportId: r.id, dueAt: new Date() });
        const result = await c.admin.get(`/api/facilities/${c.facility.id}/maintenance-history`);
        expect(result.body.data).to.have.lengthOf(1);
        expectShape(result.body.data[0], {
            reportId: c.report.id,
            Report: { id: c.report.id, title: c.report.title, Category: { id: c.category.id } },
        });
        expect((await c.other.get(`/api/facilities/${c.facility.id}/maintenance-history`)).body.data).to.have.lengthOf(0);
    });

    it("시설 고장 현황은 최근 30일 신고를 한 번씩 집계하고 조회 가능한 최근 완료 작업을 보여준다", async () => {
        const { db, facility, category, report } = c;
        const createReport = (fields) => db.Report.create({
            title: "시설 고장", description: "시설 이력 집계 확인", facilityId: facility.id,
            categoryId: category.id, userId: "student", ...fields,
        });
        const daysAgo = (days) => new Date(Date.now() - days * 86400000);
        const old = await createReport({ createdAt: daysAgo(31) });
        const other = await createReport({ userId: "other", status: "REJECTED" });
        const secondCategory = await db.Category.create({ code: "LIGHT", name: "조명" });
        await createReport({ categoryId: secondCategory.id, createdAt: daysAgo(29) });
        const ownWork = await db.WorkOrder.create({
            reportId: old.id, dueAt: daysAgo(10), status: "COMPLETED", completedAt: daysAgo(5), resolutionNote: "내 과거 정비",
        });
        const otherWork = await db.WorkOrder.create({
            reportId: other.id, dueAt: daysAgo(4), status: "COMPLETED", completedAt: daysAgo(2), resolutionNote: "다른 사용자 정비",
        });
        const hidden = await db.WorkOrder.create({
            reportId: report.id, dueAt: daysAgo(2), status: "COMPLETED", completedAt: daysAgo(1), resolutionNote: "숨긴 작업",
        });
        await hidden.destroy();
        await db.WorkOrder.bulkCreate(Array.from({ length: 2 }, () => ({ reportId: report.id, dueAt: new Date() })));
        const url = `/api/facilities/${facility.id}/maintenance-history?size=1`;
        const admin = await c.admin.get(url);
        expect(admin.status).to.equal(200);
        expect(admin.body.data).to.have.lengthOf(1);
        expectShape(admin.body.recurrence, { periodDays: 30, categories: [
            { categoryId: category.id, reportCount: 2, unresolvedCount: 1, latestCompletedWork: { id: otherWork.id } },
            { categoryId: secondCategory.id, reportCount: 1, unresolvedCount: 1, latestCompletedWork: null },
        ] });
        const own = await c.student.get(url + "&page=1");
        expect(own.status).to.equal(200);
        expectShape(own.body.recurrence.categories.find((row) => row.categoryId === category.id), {
            reportCount: 1, unresolvedCount: 1, latestCompletedWork: { id: ownWork.id, resolutionNote: "내 과거 정비" },
        });
    });

    it("수리 후 재신고는 접수 시각보다 앞선 같은 분류의 정비만 연결한다", async () => {
        const { db, facility } = c;
        const category = await db.Category.create({ code: "REPEAT", name: "반복 고장" });
        const now = Date.now();
        const daysAgo = (days) => new Date(now - days * 86400000);
        const createReport = (days, userId = "student") => db.Report.create({
            title: "반복 고장", description: "재신고 시각 확인", facilityId: facility.id, categoryId: category.id,
            createdAt: daysAgo(days), userId,
        });
        const previous = await createReport(20);
        const repeat = await createReport(4);
        const other = await createReport(2, "other");
        const complete = (reportId, days) => db.WorkOrder.create({
            reportId, dueAt: daysAgo(days), status: "COMPLETED", completedAt: daysAgo(days),
        });
        const previousWork = await complete(previous.id, 12);
        const newerWork = await complete(repeat.id, 3);

        const url = `/api/facilities/${facility.id}/maintenance-history`;
        const lookup = (response) => {
            expect(response.status).to.equal(200);
            return response.body.recurrence.categories.find((row) => row.categoryId === category.id).latestRepeatReport;
        };
        expectShape(lookup(await c.student.get(url)), {
            reportId: repeat.id, previousReportId: previous.id, previousWorkOrderId: previousWork.id, daysAfterRepair: 8,
        });
        expectShape(lookup(await c.admin.get(url)), {
            reportId: other.id, previousReportId: repeat.id, previousWorkOrderId: newerWork.id, daysAfterRepair: 1,
        });
        expect(lookup(await c.other.get(url))).to.be.null;
    });
    it("일반 사용자 등록은 403, 참조 없는 시설 삭제는 204", async () => {
        expect((await c.student.post("/api/facilities", {})).status).to.equal(403);
        const row = await c.db.Facility.create({
            name: "의자",
            building: "본관",
            room: "2",
            facilityType: "FURNITURE",
        });
        expect((await c.admin.delete("/api/facilities/" + row.id)).status).to.equal(204);
    });

    it("관리자 신고 상세는 같은 시설의 다른 신고에서 완료된 최근 작업만 보여준다", async () => {
        const { db } = c;
        const related = await db.Report.create({
            title: "이전 전원 고장", description: "이전 신고",
            userId: "student", facilityId: c.facility.id, categoryId: c.category.id,
        });
        const facility = await db.Facility.create({
            name: "다른 시설", building: "별관", room: "101", facilityType: "OTHER",
        });
        const other = await db.Report.create({
            title: "다른 시설 신고", description: "테스트",
            userId: "student", facilityId: facility.id, categoryId: c.category.id,
        });
        const completed = (reportId, day) => ({
            reportId, dueAt: "2030-01-15T00:00:00Z", status: "COMPLETED",
            completedAt: `2030-01-0${day}T00:00:00Z`, resolutionNote: "부품 교체",
        });
        const recent = await db.WorkOrder.bulkCreate([1, 2, 3, 4].map((day) => completed(related.id, day)));
        await db.WorkOrder.bulkCreate([
            completed(other.id, 7), completed(c.report.id, 7),
            { ...completed(related.id, 7), status: "IN_PROGRESS" },
        ]);
        const archived = await db.WorkOrder.create(completed(related.id, 8));
        await archived.destroy();

        const url = "/api/reports/" + c.report.id;
        const admin = await c.admin.get(url);
        expect(admin.status).to.equal(200);
        const history = admin.body.recentFacilityMaintenance;
        expect(history.map((item) => item.workOrderId)).to.deep.equal(recent.slice(1).reverse().map((item) => item.id));
        expectShape(history[0], { reportId: related.id, reportTitle: "이전 전원 고장", resolutionNote: "부품 교체" });
        const student = await c.student.get(url);
        expect(student.status).to.equal(200);
        expect(student.body).not.to.have.property("recentFacilityMaintenance");
    });

    it("시설은 미해결 신고와 미완료 작업이 정리된 뒤 비활성화할 수 있다", async () => {
        const facilityUrl = "/api/facilities/" + c.facility.id;
        const deactivate = () => c.admin.patch(facilityUrl, { active: false });
        const pending = await deactivate();
        expect(pending.status).to.equal(409);
        expectShape(pending.body, { code: "FACILITY_HAS_OPEN_WORK", details: { openReports: 1, openWorkOrders: 0 } });

        await c.report.update({ status: "RESOLVED" });
        const work = await c.db.WorkOrder.create({ reportId: c.report.id, dueAt: new Date() });
        const remainingWork = await deactivate();
        expect(remainingWork.status).to.equal(409);
        expect(remainingWork.body.details).to.deep.equal({ openReports: 0, openWorkOrders: 1 });

        await work.update({ status: "COMPLETED", completedAt: new Date() });
        const deactivated = await deactivate();
        expect(deactivated.status).to.equal(200);
        expect(deactivated.body.active).to.equal(false);
        const archive = await c.admin.patch("/api/work-orders/" + work.id, { archive: true });
        expect(archive.status).to.equal(409);
        expect(archive.body.code).to.equal("FACILITY_INACTIVE");
        expect(await c.db.WorkOrder.findByPk(work.id)).not.to.be.null;
        expect((await c.db.Report.findByPk(c.report.id)).status).to.equal("RESOLVED");

        const newReport = await c.student.post("/api/reports", {
            facilityId: c.facility.id, categoryId: c.category.id, title: "새 신고", description: "전원 불량",
        });
        expect(newReport.status).to.equal(409);
        expect(newReport.body.code).to.equal("FACILITY_INACTIVE");
    });

    it("시설 비활성화와 신고 등록이 동시에 들어와도 두 요청이 모두 성공하지 않는다", async () => {
        const facility = await c.db.Facility.create({
            name: "회의실 조명", building: "별관", room: "101", facilityType: "OTHER",
        });
        const [deactivate, create] = await Promise.all([
            c.admin.patch("/api/facilities/" + facility.id, { active: false }),
            c.student.post("/api/reports", {
                facilityId: facility.id, categoryId: c.category.id, title: "조명 고장", description: "점등 불가",
            }),
        ]);
        if (deactivate.status === 200) {
            expect(create.status).to.equal(409);
            expect(create.body.code).to.equal("FACILITY_INACTIVE");
            expect(await c.db.Report.count({ where: { facilityId: facility.id } })).to.equal(0);
        } else {
            expect(create.status).to.equal(201);
            expect(deactivate.status).to.equal(409);
            expect(deactivate.body.code).to.equal("FACILITY_HAS_OPEN_WORK");
        }
        expect((await facility.reload()).active).to.equal(create.status === 201);
    });
});

describe("API Test: [신고 이력]", () => {
    const context = suite({ technicians: true });

    it("신고 접수 이력은 작성자와 함께 저장되고 본인·관리자만 조회한다", async () => {
        const response = await context.student.post("/api/reports", {
            title: "이력 검증 신고", description: "전원이 꺼집니다.",
            facilityId: context.facility.id, categoryId: context.category.id,
        });
        expect(response.status).to.equal(201);
        const url = `/api/reports/${response.body.id}/history`;
        const history = await context.student.get(url);
        expect(history.status).to.equal(200);
        expect(history.body.data).to.have.lengthOf(1);
        expectShape(history.body.data[0], {
            action: "REPORT_CREATED", actorId: "student", actorName: "학생",
            before: null, after: { status: "REPORTED", priority: "NORMAL" },
        });
        expect((await context.admin.get(url)).status).to.equal(200);
        expect((await context.other.get(url)).status).to.equal(403);
        expect((await context.anonymous.get(url)).status).to.equal(401);
    });

    it("생성·배정·진행·완료 이력과 상태는 같은 순서로 저장된다", async () => {
        const created = await context.admin.post("/api/work-orders", {
            reportId: context.report.id, dueAt: "2030-12-01T09:00:00Z",
        });
        expect(created.status).to.equal(201);
        const url = `/api/work-orders/${created.body.id}`;
        expect((await context.admin.patch(url + "/assignee", { assigneeId: "student" })).status).to.equal(200);
        expect((await context.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).to.equal(200);
        expect((await context.student.patch(url + "/status", {
            status: "SUBMITTED", resolutionNote: "부품 교체 완료",
        })).status).to.equal(200);
        const submission = await context.db.WorkSubmission.findOne({ where: { workOrderId: created.body.id } });
        expect((await context.admin.patch(url + "/status", {
            status: "COMPLETED", submissionId: submission.id,
        })).status).to.equal(200);
        const history = await context.student.get(`/api/reports/${context.report.id}/history?sort=oldest&size=2`);
        expect(history.body.pagination.total).to.equal(5);
        expect(history.body.data.map((item) => item.action)).to.deep.equal(["WORK_CREATED", "WORK_ASSIGNED"]);
        const last = await context.student.get(`/api/reports/${context.report.id}/history`);
        expectShape(last.body.data[0], {
            actorId: "admin", before: { status: "SUBMITTED", reportStatus: "IN_PROGRESS" },
            after: { status: "COMPLETED", reportStatus: "RESOLVED", resolutionNote: "부품 교체 완료" },
        });
        const count = await context.db.ReportHistory.count();
        expect((await context.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).to.equal(409);
        expect(await context.db.ReportHistory.count()).to.equal(count);
    });

    it("신고 이력은 담당 작업의 상세만 공개하고 배정되지 않은 이력도 페이지에 유지한다", async () => {
        const input = { reportId: context.report.id, dueAt: "2030-12-01T09:00:00Z" };
        const assigned = await context.admin.post("/api/work-orders", input);
        expect(assigned.status).to.equal(201);
        expect((await context.admin.patch(`/api/work-orders/${assigned.body.id}/assignee`, {
            assigneeId: "student", supportIds: ["other"],
        })).status).to.equal(200);
        const unrelated = await context.admin.post("/api/work-orders", input);
        expect(unrelated.status).to.equal(201);

        const history = await context.student.get(`/api/reports/${context.report.id}/history?size=2`);
        expect(history.status).to.equal(200);
        expect(history.body.pagination.total).to.equal(3);
        const [masked, visible] = history.body.data;
        expectShape(masked, { workOrderId: unrelated.body.id, action: "WORK_CREATED" });
        expect(masked).not.to.have.property("actorId");
        expectShape(visible, { workOrderId: assigned.body.id, actorId: "admin" });
        expect(visible).not.to.have.property("workOrder");
    });

    it("이력 저장 실패 시 신고 상태 변경도 롤백한다", async () => {
        const original = context.db.ReportHistory.create;
        context.db.ReportHistory.create = async () => { throw new Error("이력 저장 실패 테스트"); };
        try {
            const response = await context.admin.patch(`/api/reports/${context.report.id}/status`, { status: "CONFIRMED" });
            expect(response.status).to.equal(500);
            expect((await context.db.Report.findByPk(context.report.id)).status).to.equal("REPORTED");
            expect(await context.db.ReportHistory.count()).to.equal(0);
        } finally {
            context.db.ReportHistory.create = original;
        }
    });

    it("작업 이력 저장 실패 시 작업·신고 상태 모두 롤백한다", async () => {
        const original = context.db.ReportHistory.create;
        context.db.ReportHistory.create = async () => { throw new Error("이력 저장 실패 테스트"); };
        try {
            const response = await context.admin.post("/api/work-orders", {
                reportId: context.report.id, dueAt: "2030-12-01T09:00:00Z",
            });
            expect(response.status).to.equal(500);
            expect(await context.db.WorkOrder.count()).to.equal(0);
            expect((await context.db.Report.findByPk(context.report.id)).status).to.equal("REPORTED");
        } finally {
            context.db.ReportHistory.create = original;
        }
    });

    it("우선순위와 내용 변경 이력을 기록하고 신고 삭제 시 함께 제거한다", async () => {
        const url = `/api/reports/${context.report.id}`;
        expect((await context.admin.patch(url + "/priority", { priority: "URGENT" })).status).to.equal(200);
        expect((await context.student.patch(url, { title: "제목 수정" })).status).to.equal(200);
        expect(await context.db.ReportHistory.count()).to.equal(2);
        const response = await context.student.get(url + "/history");
        expectShape(response.body.data[1], {
            action: "REPORT_PRIORITY_CHANGED", before: { priority: "NORMAL" }, after: { priority: "URGENT" },
        });
        expect((await context.student.delete(url)).status).to.equal(204);
        expect(await context.db.ReportHistory.count()).to.equal(0);
    });
});

describe("API Test: [신고]", () => {
    const c = suite();
    it("로그인 사용자의 신고는 201이며 DB에 저장된다", async () => {
        const r = await c.student.post("/api/reports", {
            title: "조명 고장",
            description: "불이 꺼짐",
            facilityId: c.facility.id,
            categoryId: c.category.id,
            userId: "other",
            status: "RESOLVED",
        });
        expect(r.status).to.equal(201);
        const row = await c.db.Report.findByPk(r.body.id);
        expect(row.userId).to.equal("student");
        expect(row.status).to.equal("REPORTED");
    });
    it("필수값 누락은 400", async () => {
        expect((await c.student.post("/api/reports", {})).status).to.equal(400);
    });
    it("검색과 페이지네이션이 실제 데이터에 맞는다", async () => {
        const r = await c.student.get("/api/reports?keyword=프로젝터&page=0&size=1");
        expect(r.status).to.equal(200);
        expect(r.body.data).to.have.lengthOf(1);
        expect(r.body.pagination.total).to.equal(1);
    });
    it("없는 신고는 404, 잘못된 ID는 400", async () => {
        expect((await c.student.get("/api/reports/99999")).status).to.equal(404);
        expect((await c.student.get("/api/reports/nope")).status).to.equal(400);
    });
    it("다른 사용자는 신고 조회·수정 불가", async () => {
        expect((await c.other.get("/api/reports/" + c.report.id)).status).to.equal(403);
        expect((await c.other.patch("/api/reports/" + c.report.id, { title: "변경" })).status).to.equal(
            403,
        );
    });
    it("일반 사용자 상태 변경은 403, 관리자 잘못된 전이는 409", async () => {
        const url = `/api/reports/${c.report.id}/status`;
        expect((await c.student.patch(url, { status: "CONFIRMED" })).status).to.equal(403);
        expect((await c.admin.patch(url, { status: "RESOLVED" })).status).to.equal(409);
        expect((await c.admin.patch(url, { status: "CONFIRMED" })).status).to.equal(200);
    });
    it("통계는 실제 신고와 일치하고 사용자별 범위를 지킨다", async () => {
        const r = await c.admin.get("/api/reports/stats");
        expect(r.body.total).to.equal(1);
        expect(r.body.REPORTED).to.equal(1);
        expect((await c.other.get("/api/reports/stats")).body.total).to.equal(0);
    });
    it("우선순위 변경·접수 신고 수정·삭제가 DB에 반영된다", async () => {
        const url = `/api/reports/${c.report.id}`;
        expect((await c.admin.patch(url + "/priority", { priority: "URGENT" })).body.priority).to.equal(
            "URGENT",
        );
        expect((await c.student.patch(url, { title: "수정된 제목" })).body.title).to.equal("수정된 제목");
        expect((await c.student.delete(url)).status).to.equal(204);
        expect(await c.db.Report.findByPk(c.report.id)).to.be.null;
    });
    it("인증 없는 조회 401, CSRF 없는 변경 403", async () => {
        expect((await c.anonymous.get("/api/reports")).status).to.equal(401);
            expect((await request(c.app).post("/api/reports").send({})).status).to.equal(403);
    });
    it("회원 가입으로 관리자 승격 불가, 비밀번호 해시 저장", async () => {
        const r = await c.anonymous.post("/api/users/register", {
            id: "newuser",
            name: "신규",
            password: "Password123!",
            role: "ADMIN",
        });
        expect(r.status).to.equal(201);
        expect(r.body.role).to.equal("USER");
        expect(r.body.password).to.be.undefined;
        expect((await c.db.User.findByPk("newuser")).password).not.to.equal("Password123!");
    });
});

describe("API Test: [카카오 로그인]", () => {

    const context = suite();
    const keys = ["APP_URL", "KAKAO_CLIENT_ID", "KAKAO_CLIENT_SECRET"];
    const connectKakao = require("../passport/kakao");
    const passport = require("passport");
    let originalEnv, originalStrategy, tokenCalls, strategy;

    beforeEach(() => {
        originalEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
        originalStrategy = passport._strategy("kakao");
        tokenCalls = [];
        Object.assign(process.env, {
            APP_URL: "http://localhost:3000",
            KAKAO_CLIENT_ID: "kakao-test",
            KAKAO_CLIENT_SECRET: "kakao-secret",
        });
        connectKakao(passport, context.db);
        strategy = passport._strategy("kakao");
        strategy._oauth2.getOAuthAccessToken = (code, params, done) => {
            tokenCalls.push({ code, params });
            done(null, "private-token", null, {});
        };
        strategy.userProfile = (accessToken, done) => done(null, { id: 123456, username: "카카오 학생" });
    });

    afterEach(() => {
        if (originalStrategy) passport.use(originalStrategy);
        else passport.unuse("kakao");
        if (originalEnv) for (const key of keys) {
            if (originalEnv[key] === undefined) delete process.env[key];
            else process.env[key] = originalEnv[key];
        }
    });

    async function begin(agent, provider) {
        const response = await agent.get(`/auth/${provider}`);
        expect(response.status).to.equal(302);
        return new URL(response.headers.location);
    }

    it("키 미설정과 알 수 없는 제공자를 안전하게 처리한다", async () => {
        delete process.env.KAKAO_CLIENT_SECRET;
        expect((await request(app).get("/auth/kakao")).headers.location).to.equal("/login?social=unavailable");
        expect((await request(app).get("/auth/toString")).status).to.equal(404);
        expect(tokenCalls).to.have.lengthOf(0);
    });

    it("카카오 state가 틀리면 거절하고 기존 state도 재사용할 수 없다", async () => {
        const agent = request.agent(app);
        const url = await begin(agent, "kakao");
        expect(url.origin).to.equal("https://kauth.kakao.com");
        const state = url.searchParams.get("state");
        expect(state).to.have.lengthOf(64);
        for (const value of ["wrong", state]) {
            const result = await agent.get("/auth/kakao/callback").query({ state: value, code: "fake" });
            expect(result.headers.location).to.equal("/login?social=invalid");
        }
        expect(tokenCalls).to.have.lengthOf(0);
    });

    it("카카오 로그인으로 계정 생성, 재로그인, 세션 및 로그아웃", async () => {
        const provider = "kakao";
        const agent = request.agent(app);
        for (let attempt = 0; attempt < 2; attempt++) {
            const url = await begin(agent, provider);
            const response = await agent.get(`/auth/${provider}/callback`).query({
                state: url.searchParams.get("state"), code: "valid-code",
            });
            expect(response.headers.location).to.equal("/");
            const me = await agent.get("/api/users/me");
            expect(me.status).to.equal(200);
            expect(me.body.id).to.match(new RegExp(`^oauth:${provider}:`));
            expect(me.body.role).to.equal("USER");
            expect(me.body.password).to.be.undefined;
        }
        expect(await context.db.User.count({ where: { id: { [Op.like]: "oauth:kakao:%" } } })).to.equal(1);
        const token = (await agent.get("/api/users/csrf")).body.csrfToken;
        expect((await agent.post("/api/users/logout").set("X-CSRF-Token", token)).status).to.equal(200);
        expect((await agent.get("/api/users/me")).status).to.equal(401);
    });

    it("사용자 취소 및 외부 서버 오류에는 계정을 만들지 않는다", async () => {
        const agent = request.agent(app);
        let url = await begin(agent, "kakao");
        expect((await agent.get("/auth/kakao/callback").query({ state: url.searchParams.get("state"), error: "access_denied" })).headers.location).to.equal("/login?social=cancelled");
        url = await begin(agent, "kakao");
        strategy._oauth2.getOAuthAccessToken = (code, params, done) => done(new Error("모의 제공자 오류"));
        expect((await agent.get("/auth/kakao/callback").query({ state: url.searchParams.get("state"), code: "bad-code" })).headers.location).to.equal("/login?social=failed");
        expect(await context.db.User.count({ where: { id: { [Op.like]: "oauth:kakao:%" } } })).to.equal(0);
    });

    it("로그인 화면에는 카카오만 표시되고 구글 인증 경로는 닫혀 있다", async () => {
        const response = await request(app).get("/login");
        expect(response.status).to.equal(200);
        expect(response.text).to.include('href="/auth/kakao"');
        expect(response.text).not.to.include('href="/auth/google"');
        for (const url of ["/auth/google", "/auth/google/callback"])
            expect((await request(app).get(url)).status).to.equal(404);
    });
});

describe("API Test: [화면]", () => {
    const c = suite();
    it("일반 사용자 주요 화면이 HTML로 렌더링된다", async () => {
        for (const url of ["/", "/reports", "/facilities", "/categories", "/reports/" + c.report.id]) {
            const r = await c.student.get(url);
            expect(r.status).to.equal(200);
            expect(r.headers["content-type"]).to.include("text/html");
            expect(r.text).to.include("FixOn");
        }
    });
    it("관리자 화면 렌더링·일반 사용자 관리자 화면 차단", async () => {
        for (const url of ["/users"]) {
            expect((await c.admin.get(url)).status).to.equal(200);
            expect((await c.student.get(url)).status).to.equal(403);
        }
    });
    it("비로그인 화면 이동·가입 화면·알 수 없는 API", async () => {
        expect((await c.anonymous.get("/")).status).to.equal(302);
        expect((await c.anonymous.get("/login")).status).to.equal(200);
        expect((await c.anonymous.get("/register")).status).to.equal(200);
        expect((await c.anonymous.get("/api/unknown")).status).to.equal(404);
    });

    it("로그인·회원가입에는 업무 사이드바가 없고 로그인 후에만 메뉴가 보인다", async () => {
        for (const url of ["/login", "/register"]) {
            const response = await c.anonymous.get(url);
            expect(response.status).to.equal(200);
            expect(response.text).to.include('class="auth-page"');
            expect(response.text).not.to.include("<aside>");
            expect(response.text).not.to.include('aria-label="주요 메뉴"');
            expect(response.text).to.include('id="auth-form"');
        }
        const workspace = await c.student.get("/");
        expect(workspace.text).to.include('class="workspace-page"');
        expect(workspace.text).to.include('aria-label="주요 메뉴"');
        expect(workspace.text).to.include('id="logout"');
    });

    it("로그인한 회원은 로그인·가입 화면 대신 대시보드로 이동한다", async () => {
        expect((await c.student.get("/login")).headers.location).to.equal("/");
        expect((await c.admin.get("/register")).headers.location).to.equal("/");
    });
    it("회원 목록·본인 정보에 비밀번호가 노출되지 않는다", async () => {
        const me = await c.student.get("/api/users/me");
        expect(me.body.id).to.equal("student");
        expect(me.body.password).to.be.undefined;
        const list = await c.admin.get("/api/users");
        expect(list.body.data).to.have.lengthOf(3);
        for (const user of list.body.data) expect(user.password).to.be.undefined;
        expect((await c.student.get("/api/users")).status).to.equal(403);
    });
});

describe("API Test: [정비 작업]", () => {
    const c = suite({ technicians: true });
    const payload = () => ({
        reportId: c.report.id,
        dueAt: "2030-12-01T09:00:00Z",
    });

    it("신고부터 두 차례 제출·출고·검수와 최종 해결까지 연결된다", async () => {
        const submittedReport = await c.student.post("/api/reports", {
            title: "조명 고장 재신고", description: "정비 시나리오",
            facilityId: c.facility.id, categoryId: c.category.id,
        });
        expect(submittedReport.status).to.equal(201);
        const reportId = submittedReport.body.id;
        const first = await work(reportId);
        const second = await work(reportId);
        const firstUrl = "/api/work-orders/" + first.id;
        const secondUrl = "/api/work-orders/" + second.id;
        expect((await c.admin.patch(firstUrl + "/assignee", { assigneeId: "student", supportIds: ["other"] })).status).to.equal(200);
        expect((await c.admin.patch(secondUrl + "/assignee", { assigneeId: "student" })).status).to.equal(200);
        expect((await c.admin.patch(secondUrl, { prerequisiteIds: [first.id] })).status).to.equal(200);
        const adminDependencies = (await c.admin.get(firstUrl)).body.dependents;
        expectShape(adminDependencies, [{ workOrder: { id: second.id, status: "ASSIGNED" } }]);
        expect((await c.student.get(firstUrl)).body.dependents).to.deep.equal(adminDependencies);
        expect((await c.other.get(firstUrl)).body.dependents).to.deep.equal([]);
        expect((await c.admin.patch(firstUrl, { prerequisiteIds: [second.id] })).status).to.equal(409);
        expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).to.equal(409);
        expect((await c.other.get("/api/work-orders")).body.data.map((item) => item.id)).to.deep.equal([first.id]);
        expect((await c.other.get(secondUrl)).status).to.equal(403);
        expect((await c.other.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).to.equal(403);
        expect((await c.admin.patch(firstUrl, { stockReceipt: { requestId: "initial-lamp-receipt", code: "LAMP", name: "램프", quantity: 2 } })).status).to.equal(200);
        const part = await c.db.Part.findOne({ where: { code: "LAMP" } });
        expect((await c.other.patch(firstUrl + "/status", { status: "IN_PROGRESS" })).status).to.equal(200);
        const submission = { status: "SUBMITTED", resolutionNote: "교체 완료" };
        expect((await c.other.patch(firstUrl + "/status", {
            ...submission, parts: [{ partId: part.id, quantity: 1 }, { partId: part.id, quantity: 2 }],
        })).status).to.equal(409);
        expect((await part.reload()).stock).to.equal(2);
        expect(await c.db.WorkPartUsage.count()).to.equal(0);
        expect((await c.other.patch(firstUrl + "/status", {
            ...submission, parts: [{ partId: part.id, quantity: 1 }],
        })).status).to.equal(200);
        expect((await c.other.patch(firstUrl + "/status", { status: "COMPLETED" })).status).to.equal(403);
        const firstSubmission = (await c.admin.get(firstUrl)).body.submissions[0];
        expect(firstSubmission.review).to.be.null;
        expect((await c.admin.patch(firstUrl + "/status", {
            status: "IN_PROGRESS", submissionId: firstSubmission.id, comment: "작동 확인 필요",
        })).status).to.equal(200);
        expect((await c.student.patch(firstUrl + "/status", {
            ...submission, parts: [{ partId: part.id, quantity: 1 }],
        })).status).to.equal(200);
        const secondSubmission = (await c.admin.get(firstUrl)).body.submissions[1];
        expect((await c.admin.patch(firstUrl + "/status", { status: "COMPLETED" })).status).to.equal(400);
        const staleReview = await c.admin.patch(firstUrl + "/status", {
            status: "COMPLETED", submissionId: firstSubmission.id,
        });
        expect(staleReview.status).to.equal(409);
        expect(staleReview.body.code).to.equal("STALE_SUBMISSION");
        expect((await c.admin.patch(firstUrl + "/status", {
            status: "COMPLETED", submissionId: secondSubmission.id,
        })).status).to.equal(200);
        expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).to.equal(200);
        const detail = await c.student.get("/api/reports/" + reportId);
        expect(detail.body.status).to.equal("IN_PROGRESS");
        expect(detail.status).to.equal(200);
        expect(detail.body.WorkOrders[0].partsUsed[0].part.name).to.equal("램프");
        expect(detail.body.WorkOrders[0].reviews.map((item) => item.decision).sort()).to.deep.equal(["APPROVED", "REJECTED"]);
        const { submissions, reviews } = detail.body.WorkOrders[0];
        expect(submissions.map((item) => item.submitterId)).to.deep.equal(["other", "student"]);
        expect(reviews.find((item) => item.decision === "REJECTED").submissionId).to.equal(submissions[0].id);
        expect(reviews.find((item) => item.decision === "APPROVED").submissionId).to.equal(submissions[1].id);
        expect(submissions.map((item) => item.review.decision)).to.deep.equal(["REJECTED", "APPROVED"]);
        const workDetail = await c.admin.get(firstUrl);
        expectShape(workDetail.body.submissions[1].review, {
            submissionId: secondSubmission.id, decision: "APPROVED", reviewer: { id: "admin" },
        });
        expect(workDetail.body.reviews).to.deep.equal(submissions.map((item) => item.review));
        expect(detail.body.WorkOrders[0].partsUsed[0].quantity).to.equal(2);
        expect((await part.reload()).stock).to.equal(0);
        expect(await c.db.StockMovement.count({ where: { type: "OUT" } })).to.equal(2);
        for (const [index, item] of submissions.entries()) {
            expect(item.stockMovements).to.have.lengthOf(1);
            expectShape(item.stockMovements[0], { partId: part.id, quantity: 1, part: { name: "램프" } });
            const ledger = await c.db.StockMovement.findByPk(item.stockMovements[0].id);
            expect(ledger.submissionId).to.equal([firstSubmission.id, secondSubmission.id][index]);
        }
        expect((await c.student.patch(secondUrl + "/status", {
            status: "SUBMITTED", resolutionNote: "정상 작동 확인",
        })).status).to.equal(200);
        const finalSubmission = (await c.admin.get(secondUrl)).body.submissions[0];
        expect((await c.admin.patch(secondUrl + "/status", {
            status: "COMPLETED", submissionId: finalSubmission.id,
        })).status).to.equal(200);
        expect((await c.student.get("/api/reports/" + reportId)).body.status).to.equal("RESOLVED");
    });

    async function work(reportId = c.report.id) {
        const r = await c.admin.post("/api/work-orders", { ...payload(), reportId });
        expect(r.status).to.equal(201);
        return r.body;
    }
    it("정상 생성·조회·수정과 신고별 여러 작업 조회", async () => {
        const row = await work();
        expect((await c.admin.get("/api/work-orders/" + row.id)).body.Report.id).to.equal(c.report.id);
        expect(
            (
                await c.admin.patch("/api/work-orders/" + row.id, {
                    resolutionNote: "점검 예정",
                })
            ).status,
        ).to.equal(200);
        const second = await work();
        await c.admin.patch("/api/work-orders/" + second.id + "/assignee", { assigneeId: "student" });
        const detail = await c.student.get("/api/reports/" + c.report.id);
        expect(detail.body.WorkOrders.map((item) => item.id)).to.deep.equal([row.id, second.id]);
        expect(detail.body.WorkOrders[1].assignee.name).to.equal("학생");
        expect(detail.body.WorkOrder.id).to.equal(row.id);
    });
    it("없는 신고에 연결하는 작업은 404", async () => {
        expect((await c.admin.post("/api/work-orders", { ...payload(), reportId: 99999 })).status).to.equal(
            404,
        );
    });
    it("정비 담당자는 본인 배정만 조회하고 작업을 만들 수 없다", async () => {
        expect((await c.student.get("/api/work-orders")).body.data).to.deep.equal([]);
        expect((await c.student.post("/api/work-orders", payload())).status).to.equal(403);
    });
    it("없는 담당자 거절·유효 담당자 배정", async () => {
        const row = await work(),
            url = `/api/work-orders/${row.id}/assignee`;
        expect((await c.admin.patch(url, { assigneeId: "missing" })).status).to.equal(404);
        expect((await c.admin.patch(url, { assigneeId: "student" })).body.status).to.equal("ASSIGNED");
        expect((await c.db.WorkAssignment.findOne({ where: { workOrderId: row.id, role: "LEAD" } })).userId).to.equal("student");
    });
    it("잘못된 전이는 409, 완료 시 처리 결과와 신고 상태 동기화", async () => {
        const row = await work(),
            url = `/api/work-orders/${row.id}`;
        expect((await c.admin.patch(url + "/status", { status: "COMPLETED" })).status).to.equal(409);
        await c.admin.patch(url + "/assignee", { assigneeId: "student" });
        expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).to.equal(200);
        expect((await c.admin.patch(url + "/status", { status: "SUBMITTED" })).status).to.equal(400);
        expect(
            (
                await c.student.patch(url + "/status", {
                    status: "SUBMITTED",
                    resolutionNote: "전원 장치 교체",
                })
            ).status,
        ).to.equal(200);
        const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
        expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).to.equal(200);
        expect((await c.db.Report.findByPk(c.report.id)).status).to.equal("RESOLVED");
        expect((await c.db.WorkOrder.findByPk(row.id)).completedAt).not.to.be.null;
        expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).to.equal(409);
    });
    it("기한 초과 조회·통계는 완료·취소 작업 제외", async () => {
        const row = await c.db.WorkOrder.create({
            reportId: c.report.id,
            dueAt: "2020-01-01T00:00:00Z",
        });
        expect((await c.admin.get("/api/work-orders/overdue")).body.data).to.have.lengthOf(1);
        expect((await c.admin.get("/api/work-orders/summary")).body.overdue).to.equal(1);
        await row.update({
            status: "COMPLETED",
            resolutionNote: "완료",
            completedAt: new Date(),
        });
        expect((await c.admin.get("/api/work-orders/overdue")).body.data).to.have.lengthOf(0);
        expect((await c.admin.get("/api/work-orders/summary")).body.overdue).to.equal(0);
    });

    it("신고별 진행 집계가 페이지, 권한, 정비 통계와 일치한다", async () => {
        const { db, report } = c;
        const other = await c.other.post("/api/reports", {
            title: "작업 없는 신고", description: "신고 범위 확인", facilityId: c.facility.id, categoryId: c.category.id,
        });
        expect(other.status).to.equal(201);
        const dueAt = "2020-01-01T00:00:00Z";
        const [late, , , archived] = await db.WorkOrder.bulkCreate(
            ["ASSIGNED", "COMPLETED", "CANCELLED", "OPEN"].map((status) => ({ reportId: report.id, status, dueAt })),
        );
        await archived.destroy();
        await db.WorkAssignment.bulkCreate([
            { workOrderId: late.id, userId: "student", role: "LEAD" },
            { workOrderId: late.id, userId: "other", role: "SUPPORT" },
        ]);
        const page = await c.student.get("/api/reports?size=1");
        expect(page.status).to.equal(200);
        expect(page.body.pagination.total).to.equal(1);
        expectShape(page.body.data, [{ id: report.id, workProgress: { total: 2, completed: 1, overdue: 1 } }]);
        const otherPage = await c.other.get("/api/reports");
        expectShape(otherPage.body.data, [{ id: other.body.id, workProgress: { total: 0, completed: 0, overdue: 0 } }]);
        expect((await c.admin.get("/api/reports?size=1")).body.pagination.total).to.equal(2);
        const summary = await c.student.get("/api/work-orders/summary");
        expectShape(summary.body, { total: 1, ASSIGNED: 1, overdue: page.body.data[0].workProgress.overdue });
    });
    it("작업이 있는 신고의 직접 상태 변경은 거절하고 관리자 삭제는 이력과 작업을 보존한다", async () => {
        const row = await work();
        const reportUrl = "/api/reports/" + c.report.id;
        expect((await c.student.delete(reportUrl)).status).to.equal(409);
        expect(
            (
                await c.admin.patch(`/api/reports/${c.report.id}/status`, {
                    status: "REJECTED",
                })
            ).status,
        ).to.equal(409);
        expect((await c.admin.delete(reportUrl)).status).to.equal(204);
        expect((await c.admin.get(reportUrl)).status).to.equal(404);
        expect((await c.admin.get("/api/work-orders/" + row.id)).status).to.equal(404);
        expect((await c.db.Report.findByPk(c.report.id, { paranoid: false })).deletedAt).not.to.be.null;
        expect((await c.db.WorkOrder.findByPk(row.id, { paranoid: false })).deletedAt).not.to.be.null;
        const history = await c.admin.get(reportUrl + "/history");
        expect(history.status).to.equal(200);
        expect(history.body.data.map((item) => item.action)).to.include("REPORT_ARCHIVED");
    });
    it("취소·재개는 신고 상태를 보존하고 담당자를 초기화한다", async () => {
        const row = await work(),
            url = `/api/work-orders/${row.id}`;
        await c.admin.patch(url + "/assignee", { assigneeId: "student" });
        expect((await c.admin.patch(url + "/status", { status: "CANCELLED" })).status).to.equal(200);
        const reopened = await c.admin.patch(url + "/status", { status: "OPEN" });
        expect(reopened.status).to.equal(200);
        expect(reopened.body.assigneeId).to.be.null;
        expect((await c.db.Report.findByPk(c.report.id)).status).to.equal("CONFIRMED");
    });
    it("동일 신고 동시 작업 생성이 각각 저장된다", async () => {
        const results = await Promise.all([
            c.admin.post("/api/work-orders", payload()),
            c.admin.post("/api/work-orders", payload()),
        ]);
        expect(results.map((x) => x.status).sort()).to.deep.equal([201, 201]);
        expect(await c.db.WorkOrder.count()).to.equal(2);
    });

    it("다른 미완료 작업이 있으면 신고를 해결 완료로 닫지 않는다", async () => {
        const first = await work();
        const second = await work();
        for (const [item, expected] of [[first, "IN_PROGRESS"], [second, "RESOLVED"]]) {
            const url = "/api/work-orders/" + item.id;
            expect((await c.admin.patch(url + "/assignee", { assigneeId: "student" })).status).to.equal(200);
            expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).to.equal(200);
            expect((await c.student.patch(url + "/status", {
                status: "SUBMITTED", resolutionNote: "처리 완료",
            })).status).to.equal(200);
            const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: item.id } });
            expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).to.equal(200);
            expect((await c.db.Report.findByPk(c.report.id)).status).to.equal(expected);
        }
    });

    it("관리자만 정비 권한을 부여하고 배정 중인 권한을 유지한다", async () => {
        await c.db.User.update({ role: "USER" }, { where: { id: "other" } });
        const row = await work();
        const url = `/api/work-orders/${row.id}`;
        expect((await c.other.get("/api/work-orders")).status).to.equal(403);
        expect((await c.other.patch("/api/users", { id: "other", role: "TECHNICIAN" })).status).to.equal(403);
        expect((await c.admin.patch(url + "/assignee", { assigneeId: "other" })).status).to.equal(400);
        expect((await c.admin.patch("/api/users", { id: "other", role: "TECHNICIAN" })).status).to.equal(200);
        expect((await c.admin.patch(url + "/assignee", { assigneeId: "other" })).body.assigneeId).to.equal("other");
        expect((await c.other.get(url)).status).to.equal(200);
        expect((await c.admin.patch("/api/users", { id: "other", role: "USER" })).status).to.equal(409);
        await assert.rejects(c.db.WorkAssignment.create({ workOrderId: row.id, role: "LEAD", userId: "student" }), { name: "SequelizeUniqueConstraintError" });
    });

    it("기존 대표 담당자와 검수 대기 작업을 새 구조로 옮긴다", async () => {
        const { DataTypes } = require("sequelize");
        const { prepareWorkSchema, migrateWorkData } = require("../config/migrate-work-submissions");
        const sequelize = c.db.sequelize;
        const query = sequelize.getQueryInterface();
        const row = await work();
        await query.addColumn("work_orders", "assigneeId", {
            type: DataTypes.STRING(100), references: { model: "users", key: "id" },
        });
        await sequelize.query("UPDATE work_orders SET assigneeId = ?, status = ?, resolutionNote = ? WHERE id = ?",
            { replacements: ["student", "SUBMITTED", "기존 처리 결과", row.id] });
        await c.db.User.update({ role: "USER" }, { where: { role: "TECHNICIAN" } });
        await query.changeColumn("users", "role", {
            type: DataTypes.ENUM("USER", "ADMIN"), allowNull: false, defaultValue: "USER",
        });
        await prepareWorkSchema(sequelize);
        await migrateWorkData(sequelize);
        await migrateWorkData(sequelize);
        expect((await query.describeTable("work_orders")).assigneeId).to.be.undefined;
        expect((await c.db.User.findByPk("student")).role).to.equal("TECHNICIAN");
        expect(await c.db.WorkSubmission.count()).to.equal(1);
        const url = `/api/work-orders/${row.id}`;
        const result = await c.admin.get(url);
        expect(result.body.assigneeId).to.equal("student");
        expect(result.body.submissions[0].resolutionNote).to.equal("기존 처리 결과");
        expect((await c.admin.patch(url + "/status", {
            status: "COMPLETED", submissionId: result.body.submissions[0].id,
        })).status).to.equal(200);
    });

    it("같은 입고 요청을 동시에 보내도 재고가 한 번만 증가한다", async () => {
        const row = await work();
        const url = `/api/work-orders/${row.id}`;
        await c.admin.patch(url + "/status", { status: "CANCELLED" });
        const receipt = { requestId: "delivery-1", code: "LAMP", name: "램프", quantity: 3 };
        const responses = await Promise.all([
            c.admin.patch(url, { stockReceipt: receipt }),
            c.admin.patch(url, { stockReceipt: receipt }),
        ]);
        expect(responses.map((response) => response.status)).to.deep.equal([200, 200]);
        expect((await c.admin.patch(url, { stockReceipt: { ...receipt, quantity: 4 } })).status).to.equal(409);
        expect((await c.db.Part.findOne({ where: { code: receipt.code } })).stock).to.equal(3);
        expect(await c.db.StockMovement.count()).to.equal(1);
        expect(await c.db.Part.count()).to.equal(1);
        expect((await c.db.WorkOrder.findByPk(row.id)).status).to.equal("CANCELLED");
    });

    it("관리자가 자신의 제출본을 승인할 수 없다", async () => {
        const row = await work();
        const url = `/api/work-orders/${row.id}`;
        await c.admin.patch(url + "/assignee", { assigneeId: "student" });
        await c.admin.patch(url + "/status", { status: "IN_PROGRESS" });
        expect((await c.admin.patch(url + "/status", {
            status: "SUBMITTED", resolutionNote: "관리자 대행 결과",
        })).status).to.equal(200);
        const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
        expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).to.equal(403);
        expect(await c.db.WorkReview.count()).to.equal(0);
    });

    it("신고 작성자는 공개 진행 상황과 승인된 결과만 조회한다", async () => {
        await c.db.Report.update({ userId: "other" }, { where: { id: c.report.id } });
        const row = await work();
        const url = `/api/work-orders/${row.id}`;
        const reportUrl = `/api/reports/${c.report.id}`;
        await c.admin.patch(url + "/assignee", { assigneeId: "student" });
        await c.student.patch(url + "/status", { status: "IN_PROGRESS" });
        await c.student.patch(url + "/status", { status: "SUBMITTED", resolutionNote: "승인되면 공개할 내용" });
        const pending = await c.other.get(reportUrl);
        expectShape(pending.body.WorkOrders[0], { status: "SUBMITTED", resolutionNote: null });
        expect(pending.body.WorkOrders[0]).not.to.have.property("submissions");
        const history = await c.other.get(reportUrl + "/history");
        expect(history.body.data[0].after).not.to.have.property("resolutionNote");
        const submitted = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
        const approval = await c.admin.patch(url + "/status", {
            status: "COMPLETED", submissionId: submitted.id, comment: "내부 검수 의견",
        });
        expect(approval.status).to.equal(200);
        const completed = await c.other.get(reportUrl);
        expectShape(completed.body.WorkOrders[0], { status: "COMPLETED", resolutionNote: "승인되면 공개할 내용" });
        expect(completed.body.WorkOrders[0]).not.to.have.property("reviews");
    });

    it("관리자만 작업을 삭제하고 선행 작업 의존성 및 출고 기록을 보존한다", async () => {
        const first = await work();
        const second = await work();
        const url = "/api/work-orders/" + first.id;
        const secondUrl = "/api/work-orders/" + second.id;
        expect((await c.student.patch(url, { archive: true })).status).to.equal(403);
        expect((await c.admin.patch(url, { archive: true, resolutionNote: "혼합 요청" })).status).to.equal(400);
        expect((await c.admin.patch(secondUrl, { prerequisiteIds: [first.id] })).status).to.equal(200);
        expect((await c.admin.patch(url, { archive: true })).status).to.equal(409);
        expect((await c.admin.patch(secondUrl, { prerequisiteIds: [] })).status).to.equal(200);

        const receipt = { requestId: "archive-demo", code: "LAMP", name: "램프", quantity: 2 };
        expect((await c.admin.patch(url, { stockReceipt: receipt })).status).to.equal(200);
        const part = await c.db.Part.findOne({ where: { code: receipt.code } });
        await c.admin.patch(url + "/assignee", { assigneeId: "student" });
        await c.student.patch(url + "/status", { status: "IN_PROGRESS" });
        expect((await c.student.patch(url + "/status", {
            status: "SUBMITTED", resolutionNote: "램프 교체", parts: [{ partId: part.id, quantity: 1 }],
        })).status).to.equal(200);

        expect((await c.admin.patch(url, { archive: true })).status).to.equal(204);
        expect((await c.admin.get(url)).status).to.equal(404);
        expect((await c.admin.get("/api/work-orders")).body.data.map((item) => item.id)).to.deep.equal([second.id]);
        expect((await c.db.Report.findByPk(c.report.id)).status).to.equal("CONFIRMED");
        expect((await part.reload()).stock).to.equal(1);
        expect(await c.db.StockMovement.count()).to.equal(2);
        expect(await c.db.WorkSubmission.count({ where: { workOrderId: first.id } })).to.equal(1);
        expect(await c.db.ReportHistory.count({ where: { workOrderId: first.id, action: "WORK_ARCHIVED" } })).to.equal(1);
    });

    it("정비 검색·담당자 조인 후에도 페이지와 전체 배정 인원이 정확하다", async () => {
        const { db } = c;
        const facility = await db.Facility.create({
            name: "별관 프로젝터", building: "별관", room: "101", facilityType: "AV_EQUIPMENT",
        });
        const category = await db.Category.create({ code: "POWER", name: "전원" });
        const report = await db.Report.create({
            title: c.report.title, description: "테스트", userId: "other", facilityId: facility.id, categoryId: category.id,
        });
        const differentTitle = await db.Report.create({
            title: "별도 고장", description: "테스트", userId: "student", facilityId: c.facility.id, categoryId: c.category.id,
        });
        const dueAt = "2020-01-01T00:00:00Z";
        const [first, second, onlyOther, unrelated] = await db.WorkOrder.bulkCreate(
            [c.report.id, c.report.id, report.id, differentTitle.id]
                .map((reportId) => ({ reportId, dueAt, status: "ASSIGNED" })),
        );
        await db.WorkAssignment.bulkCreate([
            { workOrderId: first.id, userId: "other", role: "LEAD" },
            { workOrderId: first.id, userId: "student", role: "SUPPORT" },
            { workOrderId: second.id, userId: "student", role: "LEAD" },
            { workOrderId: onlyOther.id, userId: "other", role: "LEAD" },
            { workOrderId: unrelated.id, userId: "student", role: "LEAD" },
        ]);
        const base = "/api/work-orders";
        const keyword = encodeURIComponent("프로젝터");
        const url = base + "?keyword=" + keyword + "&size=1&sort=oldest";
        const firstPage = await c.student.get(url + "&assigneeId=other");
        const secondPage = await c.student.get(url + "&page=1");
        expect(firstPage.status).to.equal(200);
        expect(secondPage.status).to.equal(200);
        expectShape(firstPage.body.pagination, { total: 2, totalPages: 2 });
        expect(firstPage.body.data.map((row) => row.id)).to.deep.equal([first.id]);
        expect(firstPage.body.data[0].assignments.map((row) => row.userId).sort()).to.deep.equal(["other", "student"]);
        expect(firstPage.body.data[0].Report.Facility.id).to.equal(c.facility.id);
        expect(firstPage.body.data[0].Report.Category.id).to.equal(c.category.id);
        expect(secondPage.body.data.map((row) => row.id)).to.deep.equal([second.id]);

        const filtered = await c.admin.get(base + "?keyword=" + keyword + "&assigneeId=other&facilityId=" + facility.id + "&categoryId=" + category.id);
        expect(filtered.status).to.equal(200);
        expect(filtered.body.data.map((row) => row.id)).to.deep.equal([onlyOther.id]);
        const expired = await c.student.get(base + "/overdue?keyword=" + keyword);
        expect(expired.status).to.equal(200);
        expect(expired.body.pagination.total).to.equal(2);
        const summary = await c.student.get(base + "/summary?assigneeId=other");
        expect(summary.status).to.equal(200);
        expectShape(summary.body, { total: 3, ASSIGNED: 3, overdue: 3 });
        const adminSummary = await c.admin.get(base + "/summary?assigneeId=other");
        expect(adminSummary.status).to.equal(200);
        expectShape(adminSummary.body, { total: 2, ASSIGNED: 2, overdue: 2 });
    });

    it("미완료 후속 작업이 선행 작업 취소를 막고 취소된 작업은 새 선행 작업으로 지정할 수 없다", async () => {
        const prerequisite = await work();
        const dependent = await work();
        const path = (row) => "/api/work-orders/" + row.id;
        const cancel = (row) => c.admin.patch(path(row) + "/status", { status: "CANCELLED" });
        expect((await c.admin.patch(path(dependent), { prerequisiteIds: [prerequisite.id] })).status).to.equal(200);

        const blocked = await cancel(prerequisite);
        expect(blocked.status).to.equal(409);
        expectShape(blocked.body, {
            code: "WORK_HAS_DEPENDENTS", details: { workOrderIds: [dependent.id] },
        });
        expect((await c.db.WorkOrder.findByPk(prerequisite.id)).status).to.equal("OPEN");

        expect((await cancel(dependent)).status).to.equal(200);
        expect((await cancel(prerequisite)).status).to.equal(200);
        const newWork = await work();
        const invalid = await c.admin.patch(path(newWork), { prerequisiteIds: [prerequisite.id] });
        expect(invalid.status).to.equal(409);
        expectShape(invalid.body, {
            code: "PREREQUISITE_CANCELLED", details: { workOrderIds: [prerequisite.id] },
        });
    });

    it("기존 출고 테이블을 갱신해도 과거 재고와 추적할 수 없는 출고를 보존한다", async () => {
        const { migrateWorkData } = require("../config/migrate-work-submissions");
        const { db } = c;
        const part = await db.Part.create({ code: "OLD", name: "기존 부품", stock: 4 });
        const move = await db.StockMovement.create({ type: "OUT", partId: part.id, actorId: "admin", quantity: 2 });
        const query = db.sequelize.getQueryInterface();
        const foreignKeys = await query.getForeignKeyReferencesForTable("stock_movements");
        const submissionKey = foreignKeys.find((key) => key.columnName === "submissionId");
        expect(submissionKey).to.not.be.undefined;
        await query.removeConstraint("stock_movements", submissionKey.constraintName);
        await query.removeColumn("stock_movements", "submissionId");
        await migrateWorkData(db.sequelize);
        await migrateWorkData(db.sequelize);
        expectShape((await db.StockMovement.findByPk(move.id)).toJSON(), { quantity: 2, submissionId: null });
        expect((await part.reload()).stock).to.equal(4);
    });
});
