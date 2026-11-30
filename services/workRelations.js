const { Op } = require("sequelize");
const { id, text, fail } = require("../routes/helpers");

function workRelations({ summary = false } = {}) {
    const userFields = ["id", "name"];
    const includes = [
        { association: "assignments", separate: true, include: [{ association: "user", attributes: userFields }] },
        { association: "dependencies", separate: true, include: [{ association: "prerequisite", attributes: ["id", "status"] }] },
    ];
    if (summary) return includes;
    return [...includes,
        { association: "partsUsed", separate: true, include: ["part"] },
        { association: "submissions", separate: true, order: [["id", "ASC"]], include: [{ association: "submitter", attributes: userFields }] },
        { association: "reviews", separate: true, include: [{ association: "reviewer", attributes: userFields }] },
    ];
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

module.exports = { workRelations, canWork, setDependencies, checkDependencies };
