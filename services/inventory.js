const { UniqueConstraintError } = require("sequelize");
const { id, text, fail } = require("../routes/helpers");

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

async function useParts(db, work, entries, actor, transaction) {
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
            where: { workOrderId: work.id, partId }, defaults: { quantity }, transaction,
        });
        if (!created) await usage.increment("quantity", { by: quantity, transaction });
        await part.decrement("stock", { by: quantity, transaction });
        await db.StockMovement.create({ partId, usageId: usage.id, actorId: actor.id, type: "OUT", quantity }, { transaction });
    }
}

module.exports = { receivePart, useParts };
