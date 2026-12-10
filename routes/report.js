const { Router } = require("express");
const { col, fn, literal } = require("sequelize");
const {
    login, admin, Op, wrap, text, id, enumeration, get, list, fail,
    reportSnapshot, recordHistory, reportScope, reportListWhere, reportRelations,
    reportPriorities: priorities, reportStates: states,
    workRelations, workDetail, overdueCount,
} = require("./helpers");

function createRouter(db) {
    const router = Router();
    router.use(login);
    const own = (req, report) => {
        if (req.user.role !== "ADMIN" && req.user.id !== report.userId)
            fail(403, "본인 신고만 접근할 수 있습니다.");
    };
    const include = reportRelations();

    function publicWork(work) {
        return {
            id: work.id, reportId: work.reportId, status: work.status, dueAt: work.dueAt,
            completedAt: work.completedAt,
            resolutionNote: work.status === "COMPLETED" ? work.resolutionNote : null,
        };
    }

    function publicHistory(row) {
        const status = (snapshot) => snapshot && { status: snapshot.status, reportStatus: snapshot.reportStatus };
        return {
            id: row.id, reportId: row.reportId, workOrderId: row.workOrderId,
            action: row.action, createdAt: row.createdAt, before: status(row.before), after: status(row.after),
        };
    }
    async function inputs(body, transaction, partial = false) {
        const data = {};
        for (const [k, max] of Object.entries({ title: 150, description: 10000 }))
            if (!partial || body[k] !== undefined) data[k] = text(body[k], k, max);
        for (const [key, Model] of [
            ["facilityId", db.Facility],
            ["categoryId", db.Category],
        ])
            if (!partial || body[key] !== undefined) {
                const row = await get(Model, body[key], { transaction, lock: transaction.LOCK.UPDATE });
                if (!row.active) fail(409, "비활성 시설·분류는 사용할 수 없습니다.", {
                    code: key === "facilityId" ? "FACILITY_INACTIVE" : "CATEGORY_INACTIVE",
                });
                data[key] = row.id;
            }
        if (body.imageUrl !== undefined) {
            if (body.imageUrl === null || body.imageUrl === "") data.imageUrl = null;
            else {
                const url = text(body.imageUrl, "이미지 URL", 1000);
                let parsed;
                try {
                    parsed = new URL(url);
                } catch {
                    fail(400, "올바른 이미지 URL이 필요합니다.");
                }
                if (!["http:", "https:"].includes(parsed.protocol))
                    fail(400, "HTTP/HTTPS URL만 허용합니다.");
                data.imageUrl = url;
            }
        }
        return data;
    }
    router.get(
        "/",
        wrap(async (req, res) => {
            await list(db.Report, req, res, reportListWhere(req.user, req.query), include,
                undefined, { prepareRows: (rows) => attachWorkProgress(db, rows) });
        }),
    );
    router.get(
        "/stats",
        wrap(async (req, res) => {
            const where = reportScope(req.user);
            const [groups, urgent] = await Promise.all([
                db.Report.count({ where, group: ["status"] }),
                db.Report.count({ where: { ...where, priority: "URGENT" } }),
            ]);
            const counts = Object.fromEntries(states.map((s) => [s, 0]));
            for (const row of groups) counts[row.status] = Number(row.count);
            res.json({
                total: Object.values(counts).reduce((total, count) => total + count, 0),
                ...counts,
                urgent,
            });
        }),
    );
    router.post(
        "/",
        wrap(async (req, res) => {
            const priority = req.body.priority === undefined
                ? "NORMAL"
                : enumeration(req.body.priority, priorities, "우선순위");
            const report = await db.sequelize.transaction(async (transaction) => {
                const data = await inputs(req.body, transaction);
                const row = await db.Report.create({
                    ...data, priority,
                    userId: req.user.id,
                    status: "REPORTED",
                }, { transaction });
                await recordHistory(db, req.user, row.id, "REPORT_CREATED", null,
                    reportSnapshot(row), transaction);
                return row;
            });
            res.status(201).json(report);
        }),
    );
    router.get(
        "/:id/history",
        wrap(async (req, res) => {
            const report = await get(db.Report, req.params.id, { paranoid: req.user.role !== "ADMIN" });
            own(req, report);
            const relations = req.user.role === "TECHNICIAN" ? [{
                association: "workOrder", attributes: ["id"], required: false, where: { reportId: report.id },
                include: [{
                    association: "assignmentFilter", attributes: ["id"], required: true, duplicating: false,
                    where: { userId: req.user.id },
                }],
            }] : [];
            await list(db.ReportHistory, req, res, { reportId: report.id }, relations, (row) => {
                if (req.user.role !== "ADMIN" && row.workOrderId && !row.workOrder) return publicHistory(row);
                const data = row.toJSON();
                delete data.workOrder;
                return data;
            });

        }),
    );
    router.route("/:id")
        .get(
            wrap(async (req, res) => {
                const row = await get(db.Report, req.params.id, { include });
                own(req, row);
                const works = await db.WorkOrder.findAll({
                    where: { reportId: row.id },
                    order: [["id", "ASC"]],
                    include: req.user.role === "USER" ? [] : workRelations({ actor: req.user }),
                });
                const detail = row.toJSON();
                detail.WorkOrders = works.map((work) => {
                    const assigned = req.user.role === "TECHNICIAN" &&
                        work.assignments.some((assignment) => assignment.userId === req.user.id);
                    return req.user.role === "ADMIN" || assigned ? workDetail(work) : publicWork(work);
                });
                if (req.user.role === "ADMIN") {
                    const recent = await db.WorkOrder.findAll({
                        attributes: ["id", "completedAt", "resolutionNote"],
                        where: { status: "COMPLETED", completedAt: { [Op.ne]: null } },
                        include: [{
                            model: db.Report, attributes: ["id", "title"], required: true,
                            where: { facilityId: row.facilityId, id: { [Op.ne]: row.id } },
                        }],
                        order: [["completedAt", "DESC"], ["id", "DESC"]],
                        limit: 3,
                    });
                    detail.recentFacilityMaintenance = recent.map((work) => ({
                        workOrderId: work.id, reportId: work.Report.id, reportTitle: work.Report.title,
                        completedAt: work.completedAt, resolutionNote: work.resolutionNote,
                    }));
                }
                res.json({ ...detail, WorkOrder: detail.WorkOrders[0] || null });
            }),
        )
        .patch(
            wrap(async (req, res) => {
                const result = await db.sequelize.transaction(async (transaction) => {
                    const data = await inputs(req.body, transaction, true);
                    if (!Object.keys(data).length) fail(400, "수정할 필드가 없습니다.");
                    const row = await get(db.Report, req.params.id, {
                        transaction,
                        lock: transaction.LOCK.UPDATE,
                    });
                    own(req, row);
                    if (req.user.role !== "ADMIN" && row.status !== "REPORTED")
                        fail(409, "접수 상태에서만 수정할 수 있습니다.");
                    if (
                        data.facilityId &&
                        data.facilityId !== row.facilityId &&
                        (await db.WorkOrder.count({
                            where: { reportId: row.id },
                            transaction,
                        }))
                    )
                        fail(409, "정비 작업이 있는 신고의 시설은 변경할 수 없습니다.");
                    const before = reportSnapshot(row);
                    await row.update(data, { transaction });
                    await recordHistory(db, req.user, row.id, "REPORT_UPDATED", before,
                        reportSnapshot(row), transaction);
                    return row;
                });
                res.json(result);
            }),
        )
        .delete(
            wrap(async (req, res) => {
                await db.sequelize.transaction(async (transaction) => {
                    const row = await get(db.Report, req.params.id, {
                        transaction,
                        lock: transaction.LOCK.UPDATE,
                    });
                    own(req, row);
                    if (req.user.role === "ADMIN") {
                        await db.WorkOrder.destroy({ where: { reportId: row.id }, transaction });
                        await row.destroy({ transaction });
                        await recordHistory(db, req.user, row.id, "REPORT_ARCHIVED", reportSnapshot(row),
                            { ...reportSnapshot(row), archived: true }, transaction);
                    } else {
                        if (row.status !== "REPORTED") fail(409, "접수 상태에서만 삭제할 수 있습니다.");
                        if (await db.WorkOrder.count({ where: { reportId: row.id }, paranoid: false, transaction }))
                            fail(409, "정비 작업이 연결된 신고는 삭제할 수 없습니다.");
                        await row.destroy({ force: true, transaction });
                    }
                });
                res.status(204).end();
            }),
        );
    router.patch(
        "/:id/status",
        admin,
        wrap(async (req, res) => {
            const target = enumeration(req.body.status, states, "상태");
            const result = await db.sequelize.transaction(async (transaction) => {
                const row = await get(db.Report, req.params.id, {
                    transaction,
                    lock: transaction.LOCK.UPDATE,
                });
                if (await db.WorkOrder.count({ where: { reportId: row.id }, transaction }))
                    fail(409, "정비 작업 상태를 통해 변경하세요.");
                const allowed = {
                    REPORTED: ["CONFIRMED", "REJECTED"],
                    CONFIRMED: ["REJECTED"],
                };
                if (!allowed[row.status]?.includes(target))
                    fail(409, "허용되지 않는 상태 변경입니다.");
                const before = reportSnapshot(row);
                await row.update({ status: target }, { transaction });
                await recordHistory(db, req.user, row.id, "REPORT_STATUS_CHANGED", before,
                    reportSnapshot(row), transaction);
                return row;
            });
            res.json(result);
        }),
    );
    router.patch(
        "/:id/priority",
        admin,
        wrap(async (req, res) => {
            const priority = enumeration(req.body.priority, priorities, "우선순위");
            const row = await db.sequelize.transaction(async (transaction) => {
                const report = await get(db.Report, req.params.id, {
                    transaction, lock: transaction.LOCK.UPDATE,
                });
                const before = reportSnapshot(report);
                await report.update({ priority }, { transaction });
                await recordHistory(db, req.user, report.id, "REPORT_PRIORITY_CHANGED", before,
                    reportSnapshot(report), transaction);
                return report;
            });
            res.json(row);
        }),
    );
    return router;
}

async function attachWorkProgress(db, reports) {
    if (!reports.length) return;
    const groups = await db.WorkOrder.findAll({
        attributes: ["reportId", [fn("COUNT", col("WorkOrder.id")), "total"],
            [literal("SUM(CASE WHEN `WorkOrder`.`status` = 'COMPLETED' THEN 1 ELSE 0 END)"), "completed"], overdueCount],
        where: { reportId: reports.map((report) => report.id), status: { [Op.ne]: "CANCELLED" } },
        group: ["reportId"], raw: true,
    });
    const byReport = new Map(groups.map((row) => [row.reportId, {
        total: Number(row.total), completed: Number(row.completed), overdue: Number(row.overdue),
    }]));
    for (const report of reports)
        report.setDataValue("workProgress", byReport.get(report.id) || { total: 0, completed: 0, overdue: 0 });
}

module.exports = createRouter(require("../models"));
module.exports.createRouter = createRouter;
