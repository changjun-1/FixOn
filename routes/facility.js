const { Router } = require("express");
const { QueryTypes } = require("sequelize");
const {
    login, admin, Op, wrap, text, bool, get, list, keyword, fail,
    reportListWhere, reportRelations, reportScope,
} = require("./helpers");

function createRouter(db) {
    const router = Router();
    router.use(login);
    const fields = (body, partial = false) => {
        const data = {};
        for (const [k, max] of Object.entries({
            name: 100,
            building: 100,
            room: 100,
            facilityType: 40,
        })) {
            if (!partial || body[k] !== undefined) data[k] = text(body[k], k, max);
        }
        if (body.description !== undefined) data.description = text(body.description, "설명", 5000);
        if (body.active !== undefined) data.active = bool(body.active);
        if (!Object.keys(data).length) fail(400, "수정할 필드가 없습니다.");
        return data;
    };
    router.route("/")
        .get(
            wrap(async (req, res) => {
                const where = {};
                for (const k of ["name", "building", "room"])
                    if (req.query[k]) where[k] = keyword(req.query[k]);
                if (req.query.keyword) where.name = keyword(req.query.keyword);
                if (req.query.facilityType) where.facilityType = req.query.facilityType;
                if (req.query.active !== undefined) {
                    if (!["true", "false"].includes(req.query.active))
                        fail(400, "active는 true 또는 false입니다.");
                    where.active = req.query.active === "true";
                }
                await list(db.Facility, req, res, where);
            }),
        )
        .post(
            admin,
            wrap(async (req, res) => res.status(201).json(await db.Facility.create(fields(req.body)))),
        );
    router.get(
        "/:id/reports",
        wrap(async (req, res) => {
            const f = await get(db.Facility, req.params.id);
            const where = { ...reportListWhere(req.user, req.query), facilityId: f.id };
            await list(db.Report, req, res, where, reportRelations());
        }),
    );
    router.get(
        "/:id/maintenance-history",
        wrap(async (req, res) => {
            const f = await get(db.Facility, req.params.id);
            const where = { ...reportScope(req.user), facilityId: f.id };
            await list(db.WorkOrder, req, res, {}, [
                { model: db.Report, where, required: true, include: reportRelations() },
            ], (work) => {
                const data = work.toJSON();
                if (req.user.role !== "ADMIN" && work.status !== "COMPLETED") delete data.resolutionNote;
                return data;
            }, { metadata: async () => ({ recurrence: await recurrenceSummary(db, where) }) });
        }),
    );
    router.route("/:id")
        .get(
            wrap(async (req, res) => res.json(await get(db.Facility, req.params.id))),
        )
        .patch(
            admin,
            wrap(async (req, res) => {
                const data = fields(req.body, true);
                const facility = await db.sequelize.transaction(async (transaction) => {
                    const row = await get(db.Facility, req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
                    if (data.active === false && row.active) {
                        const linked = { facilityId: row.id };
                        const openReports = await db.Report.count({
                            where: { ...linked, status: { [Op.notIn]: ["RESOLVED", "REJECTED"] } }, transaction,
                        });
                        const openWorkOrders = await db.WorkOrder.count({
                            where: { status: { [Op.notIn]: ["COMPLETED", "CANCELLED"] } },
                            include: [{ model: db.Report, attributes: [], required: true, where: linked }],
                            transaction,
                        });
                        if (openReports || openWorkOrders)
                            fail(409, "미해결 신고와 미완료 작업을 먼저 처리한 뒤 시설을 비활성화하세요.", {
                                code: "FACILITY_HAS_OPEN_WORK", details: { openReports, openWorkOrders },
                            });
                    }
                    return row.update(data, { transaction });
                });
                res.json(facility);
            }),
        )
        .delete(
            admin,
            wrap(async (req, res) => {
                const f = await get(db.Facility, req.params.id);
                if (await db.Report.count({ where: { facilityId: f.id } }))
                    fail(409, "신고에서 사용 중인 시설은 비활성화하세요.");
                await f.destroy();
                res.status(204).end();
            }),
        );
    return router;
}

const periodDays = 30;

async function recurrenceSummary(db, scope) {
    const rows = await db.sequelize.query(`
        WITH scoped_reports AS (
            SELECT id, categoryId, status, createdAt
            FROM reports
            WHERE facilityId = :facilityId AND deletedAt IS NULL
            ${scope.userId === undefined ? "" : "AND userId = :userId"}
        ), recent_counts AS (
            SELECT categoryId, COUNT(*) AS reportCount,
                SUM(status NOT IN ('RESOLVED', 'REJECTED')) AS unresolvedCount
            FROM scoped_reports
            WHERE createdAt >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL :periodDays DAY)
            GROUP BY categoryId
        ), completed_work AS (
            SELECT r.categoryId, r.id AS reportId, w.id AS workOrderId, w.completedAt, w.resolutionNote,
                ROW_NUMBER() OVER (PARTITION BY r.categoryId ORDER BY w.completedAt DESC, w.id DESC) AS rowNumber
            FROM scoped_reports r
            JOIN recent_counts counts ON counts.categoryId = r.categoryId
            JOIN work_orders w ON w.reportId = r.id
            WHERE w.deletedAt IS NULL AND w.status = 'COMPLETED' AND w.completedAt IS NOT NULL
        ), repeat_reports AS (
            SELECT r.categoryId, r.id AS newReportId, r.createdAt AS reportedAt,
                w.reportId AS previousReportId, w.workOrderId AS previousWorkOrderId, w.completedAt AS repairedAt,
                TIMESTAMPDIFF(DAY, w.completedAt, r.createdAt) AS daysAfterRepair,
                ROW_NUMBER() OVER (PARTITION BY r.categoryId
                    ORDER BY r.createdAt DESC, r.id DESC, w.completedAt DESC, w.workOrderId DESC) AS rowNumber
            FROM scoped_reports r
            JOIN completed_work w ON w.categoryId = r.categoryId
                AND w.reportId <> r.id AND w.completedAt < r.createdAt
            WHERE r.createdAt >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL :periodDays DAY)
                AND r.status <> 'REJECTED'
        )
        SELECT c.id AS categoryId, c.name AS categoryName, counts.reportCount, counts.unresolvedCount,
            latest.reportId, latest.workOrderId, latest.completedAt, latest.resolutionNote,
            repeatIssue.newReportId, repeatIssue.reportedAt, repeatIssue.previousReportId,
            repeatIssue.previousWorkOrderId, repeatIssue.repairedAt, repeatIssue.daysAfterRepair
        FROM recent_counts counts
        JOIN categories c ON c.id = counts.categoryId
        LEFT JOIN completed_work latest ON latest.categoryId = counts.categoryId AND latest.rowNumber = 1
        LEFT JOIN repeat_reports repeatIssue ON repeatIssue.categoryId = counts.categoryId AND repeatIssue.rowNumber = 1
        ORDER BY counts.reportCount DESC, c.name ASC, c.id ASC
    `, { type: QueryTypes.SELECT, replacements: { ...scope, periodDays } });
    return {
        periodDays,
        categories: rows.map((row) => ({
            categoryId: row.categoryId,
            categoryName: row.categoryName,
            reportCount: Number(row.reportCount),
            unresolvedCount: Number(row.unresolvedCount),
            latestCompletedWork: row.workOrderId === null ? null : {
                id: row.workOrderId, reportId: row.reportId, completedAt: row.completedAt, resolutionNote: row.resolutionNote,
            },
            latestRepeatReport: row.newReportId === null ? null : {
                reportId: row.newReportId, reportedAt: row.reportedAt,
                previousReportId: row.previousReportId, previousWorkOrderId: row.previousWorkOrderId,
                repairedAt: row.repairedAt, daysAfterRepair: Number(row.daysAfterRepair),
            },
        })),
    };
}

module.exports = createRouter(require("../models"));
module.exports.createRouter = createRouter;
