const { workSnapshot, recordHistory } = require("./reportHistory");

const { checkDependencies } = require("./workRelations");
const { useParts } = require("./inventory");
const { fail, id, text } = require("./helpers");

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
async function changeWork(db, value, actor, action, change) {
    const snapshot = await db.WorkOrder.findByPk(value);
    if (!snapshot) throw missing();
    return db.sequelize.transaction(async (transaction) => {
        const options = { transaction, lock: transaction.LOCK.UPDATE };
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
        const result = await change(work, report, transaction);
        const after = await snapshotWork();
        after.assigneeName = work.assignee?.name ?? null;
        if (work.deletedAt) after.archived = true;
        await recordHistory(db, actor, report.id, action, before,
            after, transaction, work.id);
        return result;
    });
}

async function setWorkStatus(db, work, report, status, input, actor, transaction) {
    if (!transitions[work.status]?.includes(status))
        throw Object.assign(new Error("허용되지 않는 상태 변경입니다."), { status: 409 });
    const reviewing = work.status === "SUBMITTED";
    if ((reviewing || ["CANCELLED", "OPEN"].includes(status)) && actor.role !== "ADMIN")
        fail(403, "관리자만 검수·취소·재개할 수 있습니다.");
    const data = { status };
    if (!reviewing && (status === "IN_PROGRESS" || status === "SUBMITTED"))
        await checkDependencies(db, work, transaction);
    if (status === "SUBMITTED") {
        data.resolutionNote = text(input.resolutionNote, "처리 결과", 10000);
        await db.WorkSubmission.create({
            workOrderId: work.id, submitterId: actor.id, resolutionNote: data.resolutionNote,
        }, { transaction });
        if (input.parts !== undefined) await useParts(db, work, input.parts, actor, transaction);
    }
    if (reviewing) {
        const approved = status === "COMPLETED";
        const submission = await db.WorkSubmission.findOne({
            where: { workOrderId: work.id }, order: [["id", "DESC"]], transaction,
        });
        if (!submission || submission.id !== id(input.submissionId))
            fail(409, "검수할 제출본이 변경되었습니다. 작업 상세를 다시 불러오세요.");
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

async function archiveWork(db, work, report, transaction) {
    const dependent = await db.WorkDependency.findOne({
        where: { prerequisiteId: work.id },
        include: [{ association: "workOrder", required: true, attributes: [] }],
        transaction,
    });
    if (dependent) fail(409, "다른 작업에서 선행 작업으로 사용 중입니다. 해당 연결을 해제한 뒤 삭제하세요.");
    await work.destroy({ transaction });
    await syncReportStatus(db, report, transaction);
}

module.exports = { changeWork, setWorkStatus, syncReportStatus, archiveWork };
