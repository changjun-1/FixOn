const c = require("./setup")({ technicians: true });
const payload = () => ({
    reportId: c.report.id,
    dueAt: "2030-12-01T09:00:00Z",
});

test("신고부터 두 차례 제출·출고·검수와 최종 해결까지 연결된다", async () => {
    const submittedReport = await c.student.post("/api/reports", {
        title: "조명 고장 재신고", description: "정비 시나리오",
        facilityId: c.facility.id, categoryId: c.category.id,
    });
    expect(submittedReport.status).toBe(201);
    const reportId = submittedReport.body.id;
    const first = await work(reportId);
    const second = await work(reportId);
    const firstUrl = "/api/work-orders/" + first.id;
    const secondUrl = "/api/work-orders/" + second.id;
    expect((await c.admin.patch(firstUrl + "/assignee", { assigneeId: "student", supportIds: ["other"] })).status).toBe(200);
    expect((await c.admin.patch(secondUrl + "/assignee", { assigneeId: "student" })).status).toBe(200);
    expect((await c.admin.patch(secondUrl, { prerequisiteIds: [first.id] })).status).toBe(200);
    const adminDependencies = (await c.admin.get(firstUrl)).body.dependents;
    expect(adminDependencies).toMatchObject([{ workOrder: { id: second.id, status: "ASSIGNED" } }]);
    expect((await c.student.get(firstUrl)).body.dependents).toEqual(adminDependencies);
    expect((await c.other.get(firstUrl)).body.dependents).toEqual([]);
    expect((await c.admin.patch(firstUrl, { prerequisiteIds: [second.id] })).status).toBe(409);
    expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(409);
    expect((await c.other.get("/api/work-orders")).body.data.map((item) => item.id)).toEqual([first.id]);
    expect((await c.other.get(secondUrl)).status).toBe(403);
    expect((await c.other.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(403);
    expect((await c.admin.patch(firstUrl, { stockReceipt: { requestId: "initial-lamp-receipt", code: "LAMP", name: "램프", quantity: 2 } })).status).toBe(200);
    const part = await c.db.Part.findOne({ where: { code: "LAMP" } });
    expect((await c.other.patch(firstUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(200);
    const submission = { status: "SUBMITTED", resolutionNote: "교체 완료" };
    expect((await c.other.patch(firstUrl + "/status", {
        ...submission, parts: [{ partId: part.id, quantity: 1 }, { partId: part.id, quantity: 2 }],
    })).status).toBe(409);
    expect((await part.reload()).stock).toBe(2);
    expect(await c.db.WorkPartUsage.count()).toBe(0);
    expect((await c.other.patch(firstUrl + "/status", {
        ...submission, parts: [{ partId: part.id, quantity: 1 }],
    })).status).toBe(200);
    expect((await c.other.patch(firstUrl + "/status", { status: "COMPLETED" })).status).toBe(403);
    const firstSubmission = (await c.admin.get(firstUrl)).body.submissions[0];
    expect(firstSubmission.review).toBeNull();
    expect((await c.admin.patch(firstUrl + "/status", {
        status: "IN_PROGRESS", submissionId: firstSubmission.id, comment: "작동 확인 필요",
    })).status).toBe(200);
    expect((await c.student.patch(firstUrl + "/status", {
        ...submission, parts: [{ partId: part.id, quantity: 1 }],
    })).status).toBe(200);
    const secondSubmission = (await c.admin.get(firstUrl)).body.submissions[1];
    expect((await c.admin.patch(firstUrl + "/status", { status: "COMPLETED" })).status).toBe(400);
    const staleReview = await c.admin.patch(firstUrl + "/status", {
        status: "COMPLETED", submissionId: firstSubmission.id,
    });
    expect(staleReview.status).toBe(409);
    expect(staleReview.body.code).toBe("STALE_SUBMISSION");
    expect((await c.admin.patch(firstUrl + "/status", {
        status: "COMPLETED", submissionId: secondSubmission.id,
    })).status).toBe(200);
    expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(200);
    const detail = await c.student.get("/api/reports/" + reportId);
    expect(detail.body.status).toBe("IN_PROGRESS");
    expect(detail.status).toBe(200);
    expect(detail.body.WorkOrders[0].partsUsed[0].part.name).toBe("램프");
    expect(detail.body.WorkOrders[0].reviews.map((item) => item.decision).sort()).toEqual(["APPROVED", "REJECTED"]);
    const { submissions, reviews } = detail.body.WorkOrders[0];
    expect(submissions.map((item) => item.submitterId)).toEqual(["other", "student"]);
    expect(reviews.find((item) => item.decision === "REJECTED").submissionId).toBe(submissions[0].id);
    expect(reviews.find((item) => item.decision === "APPROVED").submissionId).toBe(submissions[1].id);
    expect(submissions.map((item) => item.review.decision)).toEqual(["REJECTED", "APPROVED"]);
    const workDetail = await c.admin.get(firstUrl);
    expect(workDetail.body.submissions[1].review).toMatchObject({
        submissionId: secondSubmission.id, decision: "APPROVED", reviewer: { id: "admin" },
    });
    expect(workDetail.body.reviews).toEqual(submissions.map((item) => item.review));
    expect(detail.body.WorkOrders[0].partsUsed[0].quantity).toBe(2);
    expect((await part.reload()).stock).toBe(0);
    expect(await c.db.StockMovement.count({ where: { type: "OUT" } })).toBe(2);
    for (const [index, item] of submissions.entries()) {
        expect(item.stockMovements).toHaveLength(1);
        expect(item.stockMovements[0]).toMatchObject({ partId: part.id, quantity: 1, part: { name: "램프" } });
        const ledger = await c.db.StockMovement.findByPk(item.stockMovements[0].id);
        expect(ledger.submissionId).toBe([firstSubmission.id, secondSubmission.id][index]);
    }
    expect((await c.student.patch(secondUrl + "/status", {
        status: "SUBMITTED", resolutionNote: "정상 작동 확인",
    })).status).toBe(200);
    const finalSubmission = (await c.admin.get(secondUrl)).body.submissions[0];
    expect((await c.admin.patch(secondUrl + "/status", {
        status: "COMPLETED", submissionId: finalSubmission.id,
    })).status).toBe(200);
    expect((await c.student.get("/api/reports/" + reportId)).body.status).toBe("RESOLVED");
});

async function work(reportId = c.report.id) {
    const r = await c.admin.post("/api/work-orders", { ...payload(), reportId });
    expect(r.status).toBe(201);
    return r.body;
}
test("정상 생성·조회·수정과 신고별 여러 작업 조회", async () => {
    const row = await work();
    expect((await c.admin.get("/api/work-orders/" + row.id)).body.Report.id).toBe(c.report.id);
    expect(
        (
            await c.admin.patch("/api/work-orders/" + row.id, {
                resolutionNote: "점검 예정",
            })
        ).status,
    ).toBe(200);
    const second = await work();
    await c.admin.patch("/api/work-orders/" + second.id + "/assignee", { assigneeId: "student" });
    const detail = await c.student.get("/api/reports/" + c.report.id);
    expect(detail.body.WorkOrders.map((item) => item.id)).toEqual([row.id, second.id]);
    expect(detail.body.WorkOrders[1].assignee.name).toBe("학생");
    expect(detail.body.WorkOrder.id).toBe(row.id);
});
test("없는 신고에 연결하는 작업은 404", async () => {
    expect((await c.admin.post("/api/work-orders", { ...payload(), reportId: 99999 })).status).toBe(
        404,
    );
});
test("정비 담당자는 본인 배정만 조회하고 작업을 만들 수 없다", async () => {
    expect((await c.student.get("/api/work-orders")).body.data).toEqual([]);
    expect((await c.student.post("/api/work-orders", payload())).status).toBe(403);
});
test("없는 담당자 거절·유효 담당자 배정", async () => {
    const row = await work(),
        url = `/api/work-orders/${row.id}/assignee`;
    expect((await c.admin.patch(url, { assigneeId: "missing" })).status).toBe(404);
    expect((await c.admin.patch(url, { assigneeId: "student" })).body.status).toBe("ASSIGNED");
    expect((await c.db.WorkAssignment.findOne({ where: { workOrderId: row.id, role: "LEAD" } })).userId).toBe("student");
});
test("잘못된 전이는 409, 완료 시 처리 결과와 신고 상태 동기화", async () => {
    const row = await work(),
        url = `/api/work-orders/${row.id}`;
    expect((await c.admin.patch(url + "/status", { status: "COMPLETED" })).status).toBe(409);
    await c.admin.patch(url + "/assignee", { assigneeId: "student" });
    expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).toBe(200);
    expect((await c.admin.patch(url + "/status", { status: "SUBMITTED" })).status).toBe(400);
    expect(
        (
            await c.student.patch(url + "/status", {
                status: "SUBMITTED",
                resolutionNote: "전원 장치 교체",
            })
        ).status,
    ).toBe(200);
    const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
    expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).toBe(200);
    expect((await c.db.Report.findByPk(c.report.id)).status).toBe("RESOLVED");
    expect((await c.db.WorkOrder.findByPk(row.id)).completedAt).not.toBeNull();
    expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).toBe(409);
});
test("기한 초과 조회·통계는 완료·취소 작업 제외", async () => {
    const row = await c.db.WorkOrder.create({
        reportId: c.report.id,
        dueAt: "2020-01-01T00:00:00Z",
    });
    expect((await c.admin.get("/api/work-orders/overdue")).body.data).toHaveLength(1);
    expect((await c.admin.get("/api/work-orders/summary")).body.overdue).toBe(1);
    await row.update({
        status: "COMPLETED",
        resolutionNote: "완료",
        completedAt: new Date(),
    });
    expect((await c.admin.get("/api/work-orders/overdue")).body.data).toHaveLength(0);
    expect((await c.admin.get("/api/work-orders/summary")).body.overdue).toBe(0);
});

test("신고별 진행 집계가 페이지, 권한, 정비 통계와 일치한다", async () => {
    const { db, report } = c;
    const other = await c.other.post("/api/reports", {
        title: "작업 없는 신고", description: "신고 범위 확인", facilityId: c.facility.id, categoryId: c.category.id,
    });
    expect(other.status).toBe(201);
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
    expect(page.status).toBe(200);
    expect(page.body.pagination.total).toBe(1);
    expect(page.body.data).toMatchObject([{ id: report.id, workProgress: { total: 2, completed: 1, overdue: 1 } }]);
    const otherPage = await c.other.get("/api/reports");
    expect(otherPage.body.data).toMatchObject([{ id: other.body.id, workProgress: { total: 0, completed: 0, overdue: 0 } }]);
    expect((await c.admin.get("/api/reports?size=1")).body.pagination.total).toBe(2);
    const summary = await c.student.get("/api/work-orders/summary");
    expect(summary.body).toMatchObject({ total: 1, ASSIGNED: 1, overdue: page.body.data[0].workProgress.overdue });
});
test("작업이 있는 신고의 직접 상태 변경은 거절하고 관리자 삭제는 이력과 작업을 보존한다", async () => {
    const row = await work();
    const reportUrl = "/api/reports/" + c.report.id;
    expect((await c.student.delete(reportUrl)).status).toBe(409);
    expect(
        (
            await c.admin.patch(`/api/reports/${c.report.id}/status`, {
                status: "REJECTED",
            })
        ).status,
    ).toBe(409);
    expect((await c.admin.delete(reportUrl)).status).toBe(204);
    expect((await c.admin.get(reportUrl)).status).toBe(404);
    expect((await c.admin.get("/api/work-orders/" + row.id)).status).toBe(404);
    expect((await c.db.Report.findByPk(c.report.id, { paranoid: false })).deletedAt).not.toBeNull();
    expect((await c.db.WorkOrder.findByPk(row.id, { paranoid: false })).deletedAt).not.toBeNull();
    const history = await c.admin.get(reportUrl + "/history");
    expect(history.status).toBe(200);
    expect(history.body.data.map((item) => item.action)).toContain("REPORT_ARCHIVED");
});
test("취소·재개는 신고 상태를 보존하고 담당자를 초기화한다", async () => {
    const row = await work(),
        url = `/api/work-orders/${row.id}`;
    await c.admin.patch(url + "/assignee", { assigneeId: "student" });
    expect((await c.admin.patch(url + "/status", { status: "CANCELLED" })).status).toBe(200);
    const reopened = await c.admin.patch(url + "/status", { status: "OPEN" });
    expect(reopened.status).toBe(200);
    expect(reopened.body.assigneeId).toBeNull();
    expect((await c.db.Report.findByPk(c.report.id)).status).toBe("CONFIRMED");
});
test("동일 신고 동시 작업 생성이 각각 저장된다", async () => {
    const results = await Promise.all([
        c.admin.post("/api/work-orders", payload()),
        c.admin.post("/api/work-orders", payload()),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual([201, 201]);
    expect(await c.db.WorkOrder.count()).toBe(2);
});

test("다른 미완료 작업이 있으면 신고를 해결 완료로 닫지 않는다", async () => {
    const first = await work();
    const second = await work();
    for (const [item, expected] of [[first, "IN_PROGRESS"], [second, "RESOLVED"]]) {
        const url = "/api/work-orders/" + item.id;
        expect((await c.admin.patch(url + "/assignee", { assigneeId: "student" })).status).toBe(200);
        expect((await c.admin.patch(url + "/status", { status: "IN_PROGRESS" })).status).toBe(200);
        expect((await c.student.patch(url + "/status", {
            status: "SUBMITTED", resolutionNote: "처리 완료",
        })).status).toBe(200);
        const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: item.id } });
        expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).toBe(200);
        expect((await c.db.Report.findByPk(c.report.id)).status).toBe(expected);
    }
});

test("관리자만 정비 권한을 부여하고 배정 중인 권한을 유지한다", async () => {
    await c.db.User.update({ role: "USER" }, { where: { id: "other" } });
    const row = await work();
    const url = `/api/work-orders/${row.id}`;
    expect((await c.other.get("/api/work-orders")).status).toBe(403);
    expect((await c.other.patch("/api/users", { id: "other", role: "TECHNICIAN" })).status).toBe(403);
    expect((await c.admin.patch(url + "/assignee", { assigneeId: "other" })).status).toBe(400);
    expect((await c.admin.patch("/api/users", { id: "other", role: "TECHNICIAN" })).status).toBe(200);
    expect((await c.admin.patch(url + "/assignee", { assigneeId: "other" })).body.assigneeId).toBe("other");
    expect((await c.other.get(url)).status).toBe(200);
    expect((await c.admin.patch("/api/users", { id: "other", role: "USER" })).status).toBe(409);
    await expect(c.db.WorkAssignment.create({ workOrderId: row.id, role: "LEAD", userId: "student" }))
        .rejects.toMatchObject({ name: "SequelizeUniqueConstraintError" });
});

test("기존 대표 담당자와 검수 대기 작업을 새 구조로 옮긴다", async () => {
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
    expect((await query.describeTable("work_orders")).assigneeId).toBeUndefined();
    expect((await c.db.User.findByPk("student")).role).toBe("TECHNICIAN");
    expect(await c.db.WorkSubmission.count()).toBe(1);
    const url = `/api/work-orders/${row.id}`;
    const result = await c.admin.get(url);
    expect(result.body.assigneeId).toBe("student");
    expect(result.body.submissions[0].resolutionNote).toBe("기존 처리 결과");
    expect((await c.admin.patch(url + "/status", {
        status: "COMPLETED", submissionId: result.body.submissions[0].id,
    })).status).toBe(200);
});

test("같은 입고 요청을 동시에 보내도 재고가 한 번만 증가한다", async () => {
    const row = await work();
    const url = `/api/work-orders/${row.id}`;
    await c.admin.patch(url + "/status", { status: "CANCELLED" });
    const receipt = { requestId: "delivery-1", code: "LAMP", name: "램프", quantity: 3 };
    const responses = await Promise.all([
        c.admin.patch(url, { stockReceipt: receipt }),
        c.admin.patch(url, { stockReceipt: receipt }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect((await c.admin.patch(url, { stockReceipt: { ...receipt, quantity: 4 } })).status).toBe(409);
    expect((await c.db.Part.findOne({ where: { code: receipt.code } })).stock).toBe(3);
    expect(await c.db.StockMovement.count()).toBe(1);
    expect(await c.db.Part.count()).toBe(1);
    expect((await c.db.WorkOrder.findByPk(row.id)).status).toBe("CANCELLED");
});

test("관리자가 자신의 제출본을 승인할 수 없다", async () => {
    const row = await work();
    const url = `/api/work-orders/${row.id}`;
    await c.admin.patch(url + "/assignee", { assigneeId: "student" });
    await c.admin.patch(url + "/status", { status: "IN_PROGRESS" });
    expect((await c.admin.patch(url + "/status", {
        status: "SUBMITTED", resolutionNote: "관리자 대행 결과",
    })).status).toBe(200);
    const submission = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
    expect((await c.admin.patch(url + "/status", { status: "COMPLETED", submissionId: submission.id })).status).toBe(403);
    expect(await c.db.WorkReview.count()).toBe(0);
});

test("신고 작성자는 공개 진행 상황과 승인된 결과만 조회한다", async () => {
    await c.db.Report.update({ userId: "other" }, { where: { id: c.report.id } });
    const row = await work();
    const url = `/api/work-orders/${row.id}`;
    const reportUrl = `/api/reports/${c.report.id}`;
    await c.admin.patch(url + "/assignee", { assigneeId: "student" });
    await c.student.patch(url + "/status", { status: "IN_PROGRESS" });
    await c.student.patch(url + "/status", { status: "SUBMITTED", resolutionNote: "승인되면 공개할 내용" });
    const pending = await c.other.get(reportUrl);
    expect(pending.body.WorkOrders[0]).toMatchObject({ status: "SUBMITTED", resolutionNote: null });
    expect(pending.body.WorkOrders[0]).not.toHaveProperty("submissions");
    const history = await c.other.get(reportUrl + "/history");
    expect(history.body.data[0].after).not.toHaveProperty("resolutionNote");
    const submitted = await c.db.WorkSubmission.findOne({ where: { workOrderId: row.id } });
    const approval = await c.admin.patch(url + "/status", {
        status: "COMPLETED", submissionId: submitted.id, comment: "내부 검수 의견",
    });
    expect(approval.status).toBe(200);
    const completed = await c.other.get(reportUrl);
    expect(completed.body.WorkOrders[0]).toMatchObject({ status: "COMPLETED", resolutionNote: "승인되면 공개할 내용" });
    expect(completed.body.WorkOrders[0]).not.toHaveProperty("reviews");
});

test("관리자만 작업을 삭제하고 선행 작업 의존성 및 출고 기록을 보존한다", async () => {
    const first = await work();
    const second = await work();
    const url = "/api/work-orders/" + first.id;
    const secondUrl = "/api/work-orders/" + second.id;
    expect((await c.student.patch(url, { archive: true })).status).toBe(403);
    expect((await c.admin.patch(url, { archive: true, resolutionNote: "혼합 요청" })).status).toBe(400);
    expect((await c.admin.patch(secondUrl, { prerequisiteIds: [first.id] })).status).toBe(200);
    expect((await c.admin.patch(url, { archive: true })).status).toBe(409);
    expect((await c.admin.patch(secondUrl, { prerequisiteIds: [] })).status).toBe(200);

    const receipt = { requestId: "archive-demo", code: "LAMP", name: "램프", quantity: 2 };
    expect((await c.admin.patch(url, { stockReceipt: receipt })).status).toBe(200);
    const part = await c.db.Part.findOne({ where: { code: receipt.code } });
    await c.admin.patch(url + "/assignee", { assigneeId: "student" });
    await c.student.patch(url + "/status", { status: "IN_PROGRESS" });
    expect((await c.student.patch(url + "/status", {
        status: "SUBMITTED", resolutionNote: "램프 교체", parts: [{ partId: part.id, quantity: 1 }],
    })).status).toBe(200);

    expect((await c.admin.patch(url, { archive: true })).status).toBe(204);
    expect((await c.admin.get(url)).status).toBe(404);
    expect((await c.admin.get("/api/work-orders")).body.data.map((item) => item.id)).toEqual([second.id]);
    expect((await c.db.Report.findByPk(c.report.id)).status).toBe("CONFIRMED");
    expect((await part.reload()).stock).toBe(1);
    expect(await c.db.StockMovement.count()).toBe(2);
    expect(await c.db.WorkSubmission.count({ where: { workOrderId: first.id } })).toBe(1);
    expect(await c.db.ReportHistory.count({ where: { workOrderId: first.id, action: "WORK_ARCHIVED" } })).toBe(1);
});

test("정비 검색·담당자 조인 후에도 페이지와 전체 배정 인원이 정확하다", async () => {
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
    expect(firstPage.status).toBe(200);
    expect(secondPage.status).toBe(200);
    expect(firstPage.body.pagination).toMatchObject({ total: 2, totalPages: 2 });
    expect(firstPage.body.data.map((row) => row.id)).toEqual([first.id]);
    expect(firstPage.body.data[0].assignments.map((row) => row.userId).sort()).toEqual(["other", "student"]);
    expect(firstPage.body.data[0].Report.Facility.id).toBe(c.facility.id);
    expect(firstPage.body.data[0].Report.Category.id).toBe(c.category.id);
    expect(secondPage.body.data.map((row) => row.id)).toEqual([second.id]);

    const filtered = await c.admin.get(base + "?keyword=" + keyword + "&assigneeId=other&facilityId=" + facility.id + "&categoryId=" + category.id);
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.map((row) => row.id)).toEqual([onlyOther.id]);
    const expired = await c.student.get(base + "/overdue?keyword=" + keyword);
    expect(expired.status).toBe(200);
    expect(expired.body.pagination.total).toBe(2);
    const summary = await c.student.get(base + "/summary?assigneeId=other");
    expect(summary.status).toBe(200);
    expect(summary.body).toMatchObject({ total: 3, ASSIGNED: 3, overdue: 3 });
    const adminSummary = await c.admin.get(base + "/summary?assigneeId=other");
    expect(adminSummary.status).toBe(200);
    expect(adminSummary.body).toMatchObject({ total: 2, ASSIGNED: 2, overdue: 2 });
});

test("미완료 후속 작업이 선행 작업 취소를 막고 취소된 작업은 새 선행 작업으로 지정할 수 없다", async () => {
    const prerequisite = await work();
    const dependent = await work();
    const path = (row) => "/api/work-orders/" + row.id;
    const cancel = (row) => c.admin.patch(path(row) + "/status", { status: "CANCELLED" });
    expect((await c.admin.patch(path(dependent), { prerequisiteIds: [prerequisite.id] })).status).toBe(200);

    const blocked = await cancel(prerequisite);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({
        code: "WORK_HAS_DEPENDENTS", details: { workOrderIds: [dependent.id] },
    });
    expect((await c.db.WorkOrder.findByPk(prerequisite.id)).status).toBe("OPEN");

    expect((await cancel(dependent)).status).toBe(200);
    expect((await cancel(prerequisite)).status).toBe(200);
    const newWork = await work();
    const invalid = await c.admin.patch(path(newWork), { prerequisiteIds: [prerequisite.id] });
    expect(invalid.status).toBe(409);
    expect(invalid.body).toMatchObject({
        code: "PREREQUISITE_CANCELLED", details: { workOrderIds: [prerequisite.id] },
    });
});

test("기존 출고 테이블을 갱신해도 과거 재고와 추적할 수 없는 출고를 보존한다", async () => {
    const { migrateWorkData } = require("../config/migrate-work-submissions");
    const { db } = c;
    const part = await db.Part.create({ code: "OLD", name: "기존 부품", stock: 4 });
    const move = await db.StockMovement.create({ type: "OUT", partId: part.id, actorId: "admin", quantity: 2 });
    const query = db.sequelize.getQueryInterface();
    const foreignKeys = await query.getForeignKeyReferencesForTable("stock_movements");
    const submissionKey = foreignKeys.find((key) => key.columnName === "submissionId");
    expect(submissionKey).toBeDefined();
    await query.removeConstraint("stock_movements", submissionKey.constraintName);
    await query.removeColumn("stock_movements", "submissionId");
    await migrateWorkData(db.sequelize);
    await migrateWorkData(db.sequelize);
    expect((await db.StockMovement.findByPk(move.id)).toJSON()).toMatchObject({ quantity: 2, submissionId: null });
    expect((await part.reload()).stock).toBe(4);
});
