const { Router } = require("express");
const { col, fn, UniqueConstraintError } = require("sequelize");
const {
    admin, login, Op, wrap, text, id, date, enumeration, get, list, keyword, fail,
    workSnapshot, recordHistory, workRelations, workDetail, reportRelations, overdueFilter, overdueCount,
} = require("./helpers");
const states = ["OPEN", "ASSIGNED", "IN_PROGRESS", "SUBMITTED", "COMPLETED", "CANCELLED"];

function createRouter(db) {
    const router = Router();
    router.use(login);
    function assignmentScope(req) {
        if (req.user.role === "USER") fail(403, "정비 담당자와 관리자만 접근할 수 있습니다.");
        const userId = req.user.role !== "ADMIN" ? req.user.id
            : req.query.assigneeId ? text(req.query.assigneeId, "담당자", 100) : null;
        if (!userId) return [];
        // Each work has at most one assignment for this user, enforced by its unique index.
        return [{ association: "assignmentFilter", where: { userId }, required: true, attributes: [], duplicating: false }];
    }

    const reportInclude = { model: db.Report, include: reportRelations(), required: true };
    const include = [reportInclude, ...workRelations()];
    const listRelations = workRelations({ summary: true });

    function workList(req, res, { onlyOverdue = false } = {}) {
        const where = onlyOverdue ? { [Op.and]: overdueFilter } : {};
        const reportWhere = {};
        if (req.query.reportId !== undefined) where.reportId = id(req.query.reportId);
        if (req.query.status && !onlyOverdue) where.status = enumeration(req.query.status, states, "상태");
        if (req.query.keyword) reportWhere.title = keyword(req.query.keyword);
        for (const key of ["facilityId", "categoryId"]) {
            if (req.query[key] !== undefined) reportWhere[key] = id(req.query[key]);
        }
        return list(db.WorkOrder, req, res, where, [
            { ...reportInclude, where: reportWhere }, ...assignmentScope(req), ...listRelations,
        ]);
    }
    router.get(
        "/",
        wrap(async (req, res) => workList(req, res)),
    );
    router.get(
        "/overdue",
        wrap(async (req, res) => workList(req, res, { onlyOverdue: true })),
    );
    router.get(
        "/summary",
        wrap(async (req, res) => {
            const scope = assignmentScope(req);
            const [groups, parts] = await Promise.all([
                db.WorkOrder.findAll({
                    attributes: ["status", [fn("COUNT", col("WorkOrder.id")), "count"], overdueCount],
                    include: scope, group: [col("WorkOrder.status")], raw: true,
                }),
                db.Part.findAll({ order: [["code", "ASC"]] }),
            ]);
            const counts = Object.fromEntries(states.map((state) => [state, 0]));
            for (const row of groups) counts[row.status] = Number(row.count);
            res.json({
                total: Object.values(counts).reduce((total, count) => total + count, 0),
                parts,
                ...counts,
                overdue: groups.reduce((total, row) => total + Number(row.overdue), 0),
            });
        }),
    );
    router.post(
        "/",
        admin,
        wrap(async (req, res) => {
            const reportId = id(req.body.reportId),
                dueAt = date(req.body.dueAt);
            const row = await db.sequelize.transaction(async (transaction) => {
                const report = await get(db.Report, reportId, {
                    transaction,
                    lock: transaction.LOCK.UPDATE,
                });
                if (!["REPORTED", "CONFIRMED", "IN_PROGRESS"].includes(report.status))
                    fail(409, "현재 신고 상태에서는 작업을 만들 수 없습니다.");
                const work = await db.WorkOrder.create(
                    {
                        reportId,
                        dueAt,
                        status: "OPEN",
                        resolutionNote: req.body.resolutionNote
                            ? text(req.body.resolutionNote, "처리 결과", 10000)
                            : null,
                    },
                    { transaction },
                );
                const before = { reportStatus: report.status };
                await syncReportStatus(db, report, transaction);
                await recordHistory(db, req.user, report.id, "WORK_CREATED", before,
                    workSnapshot(work, report), transaction, work.id);
                return work;
            });
            res.status(201).json(row);
        }),
    );
    router.route("/:id")
        .get(
            wrap(async (req, res) => {
                const work = await get(db.WorkOrder, req.params.id);
                if (!await canWork(db, work, req.user)) fail(403, "배정된 작업만 조회할 수 있습니다.");
                await work.reload({ include: [reportInclude, ...workRelations({ actor: req.user })] });
                res.json(workDetail(work));
            }),
        )
        .patch(
            admin,
            wrap(async (req, res) => {
                if (req.body.archive !== undefined) {
                    if (req.body.archive !== true || Object.keys(req.body).length !== 1)
                        fail(400, "작업 삭제는 archive: true만 전송하세요.");
                    await changeWork(db, id(req.params.id), req.user, "WORK_ARCHIVED",
                        (work, report, transaction, facility) => archiveWork(db, work, report, transaction, facility),
                        { lockFacility: true });
                    return res.status(204).end();
                }
                const hasWorkChanges = ["dueAt", "resolutionNote", "prerequisiteIds"]
                    .some((field) => req.body[field] !== undefined);
                if (!hasWorkChanges) {
                    if (req.body.stockReceipt === undefined) fail(400, "수정할 필드가 없습니다.");
                    const work = await get(db.WorkOrder, req.params.id, { include });
                    await db.sequelize.transaction((transaction) => receivePart(db, req.body.stockReceipt, req.user, transaction));
                    return res.json(workDetail(work));
                }
                res.json(
                    await changeWork(db, id(req.params.id), req.user, "WORK_UPDATED",
                        (work, report, transaction) => editWork(db, work, req.body, req.user, transaction)),
                );
            }),
        );
    router.patch(
        "/:id/assignee",
        admin,
        wrap(async (req, res) => {
            const assigneeId = text(req.body.assigneeId, "담당자 ID", 100);
            res.json(
                await changeWork(db, id(req.params.id), req.user, "WORK_ASSIGNED", async (row, report, transaction) => {
                    if (!["OPEN", "ASSIGNED"].includes(row.status))
                        fail(409, "대기·배정 상태에서만 담당자를 변경할 수 있습니다.");
                    const support = req.body.supportIds ?? [];
                    if (!Array.isArray(support) || support.length > 30) fail(400, "지원 인력 목록을 확인하세요.");
                    const userIds = [...new Set([assigneeId, ...support.map((value) => text(value, "지원 인력", 100))])];
                    const users = await db.User.findAll({
                        where: { id: userIds }, order: [["id", "ASC"]],
                        transaction, lock: transaction.LOCK.UPDATE,
                    });
                    if (users.length !== userIds.length) fail(404, "배정할 사용자를 찾을 수 없습니다.");
                    if (users.some((user) => user.role !== "TECHNICIAN"))
                        fail(400, "정비 담당자 권한을 가진 회원만 배정할 수 있습니다.");
                    await db.WorkAssignment.destroy({ where: { workOrderId: row.id }, transaction });
                    await db.WorkAssignment.bulkCreate(userIds.map((userId) => ({
                        workOrderId: row.id, userId, role: userId === assigneeId ? "LEAD" : "SUPPORT",
                    })), { transaction });
                    return row.update({ status: "ASSIGNED" }, { transaction });
                }),
            );
        }),
    );
    router.patch(
        "/:id/status",
        wrap(async (req, res) => {
            const status = enumeration(req.body.status, states, "상태");
            res.json(
                await changeWork(db, id(req.params.id), req.user, "WORK_STATUS_CHANGED", async (row, report, transaction, facility) => {
                    if (!await canWork(db, row, req.user, transaction)) fail(403, "배정된 작업만 변경할 수 있습니다.");
                    return setWorkStatus(db, row, report, status, req.body, req.user, transaction, facility);
                }, { lockFacility: status === "OPEN" }),
            );
        }),
    );
    return router;
}

const transitions = {
    OPEN: ["CANCELLED"],
    ASSIGNED: ["IN_PROGRESS", "CANCELLED"],
    IN_PROGRESS: ["SUBMITTED", "CANCELLED"],
    SUBMITTED: ["COMPLETED", "IN_PROGRESS"],
    CANCELLED: ["OPEN"],
};

function missing() {
    return Object.assign(new Error("대상을 찾을 수 없습니다."), { status: 404 });
}

// Lock the report before the work order so all changes use the same lock order.
async function changeWork(db, value, actor, action, change, { lockFacility = false } = {}) {
    const snapshot = await db.WorkOrder.findByPk(value, lockFacility
        ? { include: [{ model: db.Report, attributes: ["id", "facilityId"], required: true }] }
        : undefined);
    if (!snapshot) throw missing();
    return db.sequelize.transaction(async (transaction) => {
        const options = { transaction, lock: transaction.LOCK.UPDATE };
        // Reopen/archive can turn a resolved report back into pending work.
        const facility = lockFacility ? await get(db.Facility, snapshot.Report.facilityId, options) : null;
        const report = await db.Report.findByPk(snapshot.reportId, options);
        const work = await db.WorkOrder.findByPk(value, options);
        if (!report || !work) throw missing();
        const loadAssignments = async () => work.setDataValue("assignments", await db.WorkAssignment.findAll({
            where: { workOrderId: work.id }, transaction,
            include: [{ association: "user", attributes: ["id", "name"] }],
        }));
        const snapshotWork = async () => {
            await loadAssignments();
            const dependencies = await db.WorkDependency.findAll({
                where: { workOrderId: work.id }, attributes: ["prerequisiteId"],
                order: [["prerequisiteId", "ASC"]], transaction,
            });
            return { ...workSnapshot(work, report),
                supportIds: work.getDataValue("assignments")
                    .filter((assignment) => assignment.role === "SUPPORT")
                    .map((assignment) => assignment.userId).sort(),
                prerequisiteIds: dependencies.map((dependency) => dependency.prerequisiteId),
            };
        };
        const before = await snapshotWork();
        const result = await change(work, report, transaction, facility);
        const after = await snapshotWork();
        after.assigneeName = work.assignee?.name ?? null;
        if (work.deletedAt) after.archived = true;
        await recordHistory(db, actor, report.id, action, before,
            after, transaction, work.id);
        return result;
    });
}

async function setWorkStatus(db, work, report, status, input, actor, transaction, facility) {
    if (!transitions[work.status]?.includes(status))
        throw Object.assign(new Error("허용되지 않는 상태 변경입니다."), { status: 409 });
    const reviewing = work.status === "SUBMITTED";
    if ((reviewing || ["CANCELLED", "OPEN"].includes(status)) && actor.role !== "ADMIN")
        fail(403, "관리자만 검수·취소·재개할 수 있습니다.");
    if (status === "CANCELLED") await rejectIfDependent(db, work, transaction, { pendingOnly: true });
    if (status === "OPEN" && !facility?.active)
        fail(409, "비활성 시설의 정비 작업은 재개할 수 없습니다.", { code: "FACILITY_INACTIVE" });
    const data = { status };
    if (!reviewing && (status === "IN_PROGRESS" || status === "SUBMITTED"))
        await checkDependencies(db, work, transaction);
    if (status === "SUBMITTED") {
        data.resolutionNote = text(input.resolutionNote, "처리 결과", 10000);
        const submission = await db.WorkSubmission.create({
            workOrderId: work.id, submitterId: actor.id, resolutionNote: data.resolutionNote,
        }, { transaction });
        if (input.parts !== undefined) await useParts(db, submission, input.parts, actor, transaction);
    }
    if (reviewing) {
        const approved = status === "COMPLETED";
        const submission = await db.WorkSubmission.findOne({
            where: { workOrderId: work.id }, order: [["id", "DESC"]], transaction,
        });
        if (!submission || submission.id !== id(input.submissionId))
            fail(409, "검수할 제출본이 변경되었습니다. 작업 상세를 다시 불러오세요.", { code: "STALE_SUBMISSION" });
        if (approved && submission.submitterId === actor.id)
            fail(403, "본인이 제출한 결과는 다른 관리자가 승인해야 합니다.");
        await db.WorkReview.create({
            workOrderId: work.id, submissionId: submission.id, reviewerId: actor.id,
            decision: approved ? "APPROVED" : "REJECTED",
            comment: approved && !input.comment ? null : text(input.comment, "검수 의견", 5000),
        }, { transaction });
        if (approved) data.completedAt = new Date();
    }
    if (status === "OPEN") {
        await db.WorkAssignment.destroy({ where: { workOrderId: work.id }, transaction });
        data.completedAt = null;
    }
    await work.update(data, { transaction });
    await syncReportStatus(db, report, transaction);
    return work;
}

async function syncReportStatus(db, report, transaction) {
    const work = await db.WorkOrder.findAll({
        where: { reportId: report.id },
        attributes: ["status"],
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    const active = work.filter((item) => item.status !== "CANCELLED");
    let status = "CONFIRMED";
    if (active.length && active.every((item) => item.status === "COMPLETED")) {
        status = "RESOLVED";
    } else if (active.some((item) => ["IN_PROGRESS", "SUBMITTED", "COMPLETED"].includes(item.status))) {
        status = "IN_PROGRESS";
    }
    await report.update({ status }, { transaction });
}

async function editWork(db, work, input, actor, transaction) {
    if (["COMPLETED", "CANCELLED", "SUBMITTED"].includes(work.status))
        fail(409, "종료된 작업은 수정할 수 없습니다.");
    const data = {};
    if (input.dueAt !== undefined) data.dueAt = date(input.dueAt);
    if (input.resolutionNote !== undefined) data.resolutionNote = text(input.resolutionNote, "처리 결과", 10000);
    if (input.prerequisiteIds !== undefined) {
        if (!["OPEN", "ASSIGNED"].includes(work.status))
            fail(409, "시작 전 작업만 선행 조건을 변경할 수 있습니다.");
        await setDependencies(db, work, input.prerequisiteIds, transaction);
    }
    if (input.stockReceipt !== undefined) await receivePart(db, input.stockReceipt, actor, transaction);
    return work.update(data, { transaction });
}

async function archiveWork(db, work, report, transaction, facility) {
    await rejectIfDependent(db, work, transaction);
    await work.destroy({ transaction });
    await syncReportStatus(db, report, transaction);
    if (!facility.active && !["RESOLVED", "REJECTED"].includes(report.status))
        fail(409, "이 작업을 삭제하면 비활성 시설의 신고가 다시 열립니다.", { code: "FACILITY_INACTIVE" });
}

async function canWork(db, work, actor, transaction) {
    if (actor.role !== "TECHNICIAN") return actor.role === "ADMIN";
    return Boolean(await db.WorkAssignment.findOne({
        where: { workOrderId: work.id, userId: actor.id }, transaction,
    }));
}

async function setDependencies(db, work, values, transaction) {
    if (!Array.isArray(values) || values.length > 50) fail(400, "선행 작업은 50개까지 지정할 수 있습니다.");
    const ids = [...new Set(values.map(id))];
    const siblings = await db.WorkOrder.findAll({ where: { reportId: work.reportId }, transaction });
    const siblingIds = new Set(siblings.map((item) => item.id));
    if (ids.some((value) => value === work.id || !siblingIds.has(value)))
        fail(400, "같은 신고의 다른 작업만 선행 작업으로 지정할 수 있습니다.");
    const cancelled = siblings.filter((item) => ids.includes(item.id) && item.status === "CANCELLED");
    if (cancelled.length) fail(409, "취소된 작업은 선행 작업으로 지정할 수 없습니다.", {
        code: "PREREQUISITE_CANCELLED", details: { workOrderIds: cancelled.map((item) => item.id) },
    });
    const links = await db.WorkDependency.findAll({
        where: { workOrderId: [...siblingIds] }, transaction,
    });
    const graph = new Map();
    for (const link of links) {
        if (!graph.has(link.workOrderId)) graph.set(link.workOrderId, []);
        graph.get(link.workOrderId).push(link.prerequisiteId);
    }
    const queue = [...ids];
    const visited = new Set();
    while (queue.length) {
        const current = queue.pop();
        if (current === work.id) fail(409, "선행 작업 관계가 순환합니다.");
        if (visited.has(current)) continue;
        visited.add(current);
        queue.push(...(graph.get(current) || []));
    }
    await db.WorkDependency.destroy({ where: { workOrderId: work.id }, transaction });
    await db.WorkDependency.bulkCreate(ids.map((prerequisiteId) => ({
        workOrderId: work.id, prerequisiteId,
    })), { transaction });
}

async function checkDependencies(db, work, transaction) {
    const waiting = await db.WorkDependency.count({
        where: { workOrderId: work.id },
        include: [{ association: "prerequisite", where: { status: { [Op.ne]: "COMPLETED" } } }],
        transaction,
    });
    if (waiting) fail(409, "선행 작업이 모두 승인된 뒤 진행할 수 있습니다.");
}

async function rejectIfDependent(db, work, transaction, { pendingOnly = false } = {}) {
    const links = await db.WorkDependency.findAll({
        where: { prerequisiteId: work.id },
        attributes: ["workOrderId"],
        include: [{
            association: "workOrder", required: true, attributes: [],
            ...(pendingOnly ? { where: { status: { [Op.notIn]: ["COMPLETED", "CANCELLED"] } } } : {}),
        }],
        order: [["workOrderId", "ASC"]],
        transaction,
    });
    if (links.length) fail(409, pendingOnly
        ? "이 작업을 기다리는 후속 작업이 있습니다. 연결을 해제하거나 후속 작업을 먼저 취소하세요."
        : "다른 작업에서 선행 작업으로 사용 중입니다. 해당 연결을 해제한 뒤 삭제하세요.", {
        code: "WORK_HAS_DEPENDENTS", details: { workOrderIds: links.map((link) => link.workOrderId) },
    });
}

async function receivePart(db, input, actor, transaction) {
    const requestId = text(input?.requestId, "입고 요청 번호", 64).toLowerCase();
    if (!/^[a-z0-9-]+$/.test(requestId)) fail(400, "입고 요청 번호 형식이 잘못되었습니다.");
    const code = text(input.code, "부품 코드", 40).toUpperCase();
    const name = text(input.name, "부품 이름", 100);
    const quantity = id(input.quantity);
    const now = new Date();
    await db.sequelize.query(
        "INSERT INTO parts (code, name, stock, createdAt, updatedAt) VALUES (?, ?, 0, ?, ?) ON DUPLICATE KEY UPDATE id = id",
        { replacements: [code, name, now, now], transaction },
    );
    const part = await db.Part.findOne({ where: { code }, transaction, lock: transaction.LOCK.UPDATE });
    try {
        await db.StockMovement.create({
            requestId, partId: part.id, actorId: actor.id, type: "IN", quantity,
        }, { transaction });
    } catch (error) {
        if (!(error instanceof UniqueConstraintError)) throw error;
        const receipt = await db.StockMovement.findOne({
            where: { requestId }, transaction, lock: transaction.LOCK.UPDATE,
        });
        if (!receipt || receipt.partId !== part.id || receipt.actorId !== actor.id || receipt.quantity !== quantity)
            fail(409, "이미 다른 입고에 사용한 요청 번호입니다.");
        return;
    }
    await part.increment("stock", { by: quantity, transaction });
}

async function useParts(db, submission, entries, actor, transaction) {
    if (!Array.isArray(entries) || entries.length > 50) fail(400, "부품 사용 목록을 확인하세요.");
    const quantities = new Map();
    for (const entry of entries) {
        const partId = id(entry?.partId);
        quantities.set(partId, (quantities.get(partId) || 0) + id(entry?.quantity));
    }
    const items = [...quantities].sort(([first], [second]) => first - second);
    for (const [partId, quantity] of items) {
        const part = await db.Part.findByPk(partId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!part) fail(404, "부품을 찾을 수 없습니다.");
        if (part.stock < quantity) fail(409, "부품 재고가 부족합니다.");
        const [usage, created] = await db.WorkPartUsage.findOrCreate({
            where: { workOrderId: submission.workOrderId, partId }, defaults: { quantity }, transaction,
        });
        if (!created) await usage.increment("quantity", { by: quantity, transaction });
        await part.decrement("stock", { by: quantity, transaction });
        await db.StockMovement.create({
            partId, usageId: usage.id, submissionId: submission.id, actorId: actor.id, type: "OUT", quantity,
        }, { transaction });
    }
}

module.exports = createRouter(require("../models"));
module.exports.createRouter = createRouter;
