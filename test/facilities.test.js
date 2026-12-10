const c = require("./setup")();
test("관리자 시설 등록·수정이 DB에 반영된다", async () => {
    const r = await c.admin.post("/api/facilities", {
        name: "냉방기",
        building: "도서관",
        room: "201",
        facilityType: "HVAC",
    });
    expect(r.status).toBe(201);
    expect((await c.admin.patch("/api/facilities/" + r.body.id, { room: "202" })).status).toBe(200);
    expect((await c.db.Facility.findByPk(r.body.id)).room).toBe("202");
});
test("시설 검색·필터와 없는 시설 조회", async () => {
    expect(
        (await c.student.get("/api/facilities?building=본관&active=true")).body.pagination.total,
    ).toBe(1);
    expect((await c.student.get("/api/facilities?building=별관")).body.data).toHaveLength(0);
    expect((await c.student.get("/api/facilities/99999")).status).toBe(404);
});
test("참조 중 시설 삭제는 409", async () => {
    expect((await c.admin.delete("/api/facilities/" + c.facility.id)).status).toBe(409);
    expect(await c.db.Facility.findByPk(c.facility.id)).not.toBeNull();
});
test("시설별 신고 조회와 사용자별 범위", async () => {
    const url = `/api/facilities/${c.facility.id}/reports`;
    expect((await c.student.get(url)).body.data[0].id).toBe(c.report.id);
    expect((await c.other.get(url)).body.data).toHaveLength(0);
});
test("정비 이력에 다른 시설 작업이 섞이지 않는다", async () => {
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
    expect(result.body.data).toHaveLength(1);
    expect(result.body.data[0]).toMatchObject({
        reportId: c.report.id,
        Report: { id: c.report.id, title: c.report.title, Category: { id: c.category.id } },
    });
    expect((await c.other.get(`/api/facilities/${c.facility.id}/maintenance-history`)).body.data).toHaveLength(0);
});

test("시설 고장 현황은 최근 30일 신고를 한 번씩 집계하고 조회 가능한 최근 완료 작업을 보여준다", async () => {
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
    expect(admin.status).toBe(200);
    expect(admin.body.data).toHaveLength(1);
    expect(admin.body.recurrence).toMatchObject({ periodDays: 30, categories: [
        { categoryId: category.id, reportCount: 2, unresolvedCount: 1, latestCompletedWork: { id: otherWork.id } },
        { categoryId: secondCategory.id, reportCount: 1, unresolvedCount: 1, latestCompletedWork: null },
    ] });
    const own = await c.student.get(url + "&page=1");
    expect(own.status).toBe(200);
    expect(own.body.recurrence.categories.find((row) => row.categoryId === category.id)).toMatchObject({
        reportCount: 1, unresolvedCount: 1, latestCompletedWork: { id: ownWork.id, resolutionNote: "내 과거 정비" },
    });
});

test("수리 후 재신고는 접수 시각보다 앞선 같은 분류의 정비만 연결한다", async () => {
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
        expect(response.status).toBe(200);
        return response.body.recurrence.categories.find((row) => row.categoryId === category.id).latestRepeatReport;
    };
    expect(lookup(await c.student.get(url))).toMatchObject({
        reportId: repeat.id, previousReportId: previous.id, previousWorkOrderId: previousWork.id, daysAfterRepair: 8,
    });
    expect(lookup(await c.admin.get(url))).toMatchObject({
        reportId: other.id, previousReportId: repeat.id, previousWorkOrderId: newerWork.id, daysAfterRepair: 1,
    });
    expect(lookup(await c.other.get(url))).toBeNull();
});
test("일반 사용자 등록은 403, 참조 없는 시설 삭제는 204", async () => {
    expect((await c.student.post("/api/facilities", {})).status).toBe(403);
    const row = await c.db.Facility.create({
        name: "의자",
        building: "본관",
        room: "2",
        facilityType: "FURNITURE",
    });
    expect((await c.admin.delete("/api/facilities/" + row.id)).status).toBe(204);
});

test("관리자 신고 상세는 같은 시설의 다른 신고에서 완료된 최근 작업만 보여준다", async () => {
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
    expect(admin.status).toBe(200);
    const history = admin.body.recentFacilityMaintenance;
    expect(history.map((item) => item.workOrderId)).toEqual(recent.slice(1).reverse().map((item) => item.id));
    expect(history[0]).toMatchObject({ reportId: related.id, reportTitle: "이전 전원 고장", resolutionNote: "부품 교체" });
    const student = await c.student.get(url);
    expect(student.status).toBe(200);
    expect(student.body).not.toHaveProperty("recentFacilityMaintenance");
});

test("시설은 미해결 신고와 미완료 작업이 정리된 뒤 비활성화할 수 있다", async () => {
    const facilityUrl = "/api/facilities/" + c.facility.id;
    const deactivate = () => c.admin.patch(facilityUrl, { active: false });
    const pending = await deactivate();
    expect(pending.status).toBe(409);
    expect(pending.body).toMatchObject({ code: "FACILITY_HAS_OPEN_WORK", details: { openReports: 1, openWorkOrders: 0 } });

    await c.report.update({ status: "RESOLVED" });
    const work = await c.db.WorkOrder.create({ reportId: c.report.id, dueAt: new Date() });
    const remainingWork = await deactivate();
    expect(remainingWork.status).toBe(409);
    expect(remainingWork.body.details).toEqual({ openReports: 0, openWorkOrders: 1 });

    await work.update({ status: "COMPLETED", completedAt: new Date() });
    const deactivated = await deactivate();
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.active).toBe(false);
    const archive = await c.admin.patch("/api/work-orders/" + work.id, { archive: true });
    expect(archive.status).toBe(409);
    expect(archive.body.code).toBe("FACILITY_INACTIVE");
    expect(await c.db.WorkOrder.findByPk(work.id)).not.toBeNull();
    expect((await c.db.Report.findByPk(c.report.id)).status).toBe("RESOLVED");

    const newReport = await c.student.post("/api/reports", {
        facilityId: c.facility.id, categoryId: c.category.id, title: "새 신고", description: "전원 불량",
    });
    expect(newReport.status).toBe(409);
    expect(newReport.body.code).toBe("FACILITY_INACTIVE");
});

test("시설 비활성화와 신고 등록이 동시에 들어와도 두 요청이 모두 성공하지 않는다", async () => {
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
        expect(create.status).toBe(409);
        expect(create.body.code).toBe("FACILITY_INACTIVE");
        expect(await c.db.Report.count({ where: { facilityId: facility.id } })).toBe(0);
    } else {
        expect(create.status).toBe(201);
        expect(deactivate.status).toBe(409);
        expect(deactivate.body.code).toBe("FACILITY_HAS_OPEN_WORK");
    }
    expect((await facility.reload()).active).toBe(create.status === 201);
});
