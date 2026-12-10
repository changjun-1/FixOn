const c = require("./setup")({ technicians: true });
const payload = () => ({
    reportId: c.report.id,
    dueAt: "2030-12-01T09:00:00Z",
});

test("배정, 선행 작업, 부품 사용, 검수가 기존 API에서 연결된다", async () => {
    const first = await work();
    const second = await work();
    const firstUrl = "/api/work-orders/" + first.id;
    const secondUrl = "/api/work-orders/" + second.id;
    expect((await c.admin.patch(firstUrl + "/assignee", { assigneeId: "student", supportIds: ["other"] })).status).toBe(200);
    expect((await c.admin.patch(secondUrl + "/assignee", { assigneeId: "student" })).status).toBe(200);
    expect((await c.admin.patch(secondUrl, { prerequisiteIds: [first.id] })).status).toBe(200);
    expect((await c.admin.patch(firstUrl, { prerequisiteIds: [second.id] })).status).toBe(409);
    expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(409);
    expect((await c.other.get("/api/work-orders")).body.data.map((item) => item.id)).toEqual([first.id]);
    expect((await c.other.get(secondUrl)).status).toBe(403);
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
    expect((await c.admin.patch(firstUrl + "/status", {
        status: "IN_PROGRESS", submissionId: firstSubmission.id, comment: "작동 확인 필요",
    })).status).toBe(200);
    expect((await c.student.patch(firstUrl + "/status", {
        ...submission, parts: [{ partId: part.id, quantity: 1 }],
    })).status).toBe(200);
    const secondSubmission = (await c.admin.get(firstUrl)).body.submissions[1];
    expect((await c.admin.patch(firstUrl + "/status", { status: "COMPLETED" })).status).toBe(400);
    expect((await c.admin.patch(firstUrl + "/status", {
        status: "COMPLETED", submissionId: firstSubmission.id,
    })).status).toBe(409);
    expect((await c.admin.patch(firstUrl + "/status", {
        status: "COMPLETED", submissionId: secondSubmission.id,
    })).status).toBe(200);
    expect((await c.student.patch(secondUrl + "/status", { status: "IN_PROGRESS" })).status).toBe(200);
    const detail = await c.student.get("/api/reports/" + c.report.id);
    expect(detail.status).toBe(200);
    expect(detail.body.WorkOrders[0].partsUsed[0].part.name).toBe("램프");
    expect(detail.body.WorkOrders[0].reviews.map((item) => item.decision).sort()).toEqual(["APPROVED", "REJECTED"]);
    const { submissions, reviews } = detail.body.WorkOrders[0];
    expect(submissions.map((item) => item.submitterId)).toEqual(["other", "student"]);
    expect(reviews.find((item) => item.decision === "REJECTED").submissionId).toBe(submissions[0].id);
    expect(reviews.find((item) => item.decision === "APPROVED").submissionId).toBe(submissions[1].id);
    expect(detail.body.WorkOrders[0].partsUsed[0].quantity).toBe(2);
    expect((await part.reload()).stock).toBe(0);
    expect(await c.db.StockMovement.count({ where: { type: "OUT" } })).toBe(2);
});

async function work() {
    const r = await c.admin.post("/api/work-orders", payload());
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
