const { DataTypes } = require("sequelize");

async function prepareWorkSchema(sequelize) {
    const query = sequelize.getQueryInterface();
    const tables = await query.showAllTables();
    for (const table of ["reports", "work_orders"]) {
        if (!tables.includes(table)) continue;
        const columns = await query.describeTable(table);
        if (!columns.deletedAt)
            await query.addColumn(table, "deletedAt", { type: DataTypes.DATE, allowNull: true });
    }
    if (tables.includes("users")) {
        const { role } = await query.describeTable("users");
        if (!role.type.includes("TECHNICIAN"))
            await query.changeColumn("users", "role", {
                type: DataTypes.ENUM("USER", "ADMIN", "TECHNICIAN"),
                allowNull: false, defaultValue: "USER",
            });
    }
    if (tables.includes("stock_movements")) {
        const columns = await query.describeTable("stock_movements");
        if (!columns.requestId)
            await query.addColumn("stock_movements", "requestId", { type: DataTypes.STRING(64), allowNull: true });
    }
    if (tables.includes("work_assignments")) {
        const columns = await query.describeTable("work_assignments");
        if (!columns.leadSlot)
            await query.addColumn("work_assignments", "leadSlot", { type: DataTypes.TINYINT, allowNull: true });
        await sequelize.query("UPDATE work_assignments SET leadSlot = 1 WHERE role = 'LEAD' AND leadSlot IS NULL");
    }
}

async function migrateWorkData(sequelize) {
    const query = sequelize.getQueryInterface();
    const stock = await query.describeTable("stock_movements");
    if (!stock.submissionId) {
        await query.addColumn("stock_movements", "submissionId", {
            type: DataTypes.INTEGER,
            allowNull: true,
            references: { model: "work_submissions", key: "id" },
            onDelete: "RESTRICT",
        });
    }
    const reviews = await query.describeTable("work_reviews");
    if (!reviews.submissionId) {
        await query.addColumn("work_reviews", "submissionId", {
            type: DataTypes.INTEGER,
            allowNull: true,
            unique: true,
            references: { model: "work_submissions", key: "id" },
            onDelete: "RESTRICT",
        });
    }

    const orders = await query.describeTable("work_orders");
    await sequelize.transaction(async (transaction) => {
        if (orders.assigneeId) {
            await sequelize.query(`
                INSERT INTO work_assignments (workOrderId, userId, role, leadSlot, createdAt, updatedAt)
                SELECT w.id, w.assigneeId, 'LEAD', 1, NOW(), NOW()
                FROM work_orders w
                WHERE w.assigneeId IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM work_assignments a WHERE a.workOrderId = w.id AND a.role = 'LEAD')
                ON DUPLICATE KEY UPDATE role = 'LEAD', leadSlot = 1
            `, { transaction });
            await sequelize.query(`
                UPDATE users u
                JOIN work_assignments a ON a.userId = u.id
                SET u.role = 'TECHNICIAN'
                WHERE u.role = 'USER'
            `, { transaction });
        }
        await sequelize.query(`
            INSERT INTO work_submissions (workOrderId, resolutionNote, createdAt, updatedAt)
            SELECT w.id, w.resolutionNote, w.updatedAt, w.updatedAt
            FROM work_orders w
            WHERE w.deletedAt IS NULL AND w.status = 'SUBMITTED' AND w.resolutionNote IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM work_submissions s WHERE s.workOrderId = w.id)
        `, { transaction });
    });
    if (orders.assigneeId) {
        const constraints = await query.getForeignKeyReferencesForTable("work_orders");
        for (const constraint of constraints.filter((item) => item.columnName === "assigneeId"))
            await query.removeConstraint("work_orders", constraint.constraintName);
        await query.removeColumn("work_orders", "assigneeId");
    }
}

module.exports = { prepareWorkSchema, migrateWorkData };
