const { Model, DataTypes: D } = require("sequelize");

module.exports = class WorkAssignment extends Model {
    static init(sequelize) {
        return super.init({
            role: {
                type: D.ENUM("LEAD", "SUPPORT"),
                allowNull: false,
                set(value) {
                    this.setDataValue("role", value);
                    this.setDataValue("leadSlot", value === "LEAD" ? 1 : null);
                },
            },
            leadSlot: { type: D.TINYINT, allowNull: true },
        }, { sequelize, modelName: "WorkAssignment", tableName: "work_assignments", indexes: [{ unique: true, fields: ["workOrderId", "userId"] },
            { name: "work_assignments_one_lead", unique: true, fields: ["workOrderId", "leadSlot"] }] });
    }

    static associate(db) {
        this.belongsTo(db.WorkOrder, { as: "workOrder", foreignKey: { name: "workOrderId", allowNull: false }, onDelete: "RESTRICT" });
        this.belongsTo(db.User, { as: "user", foreignKey: { name: "userId", allowNull: false }, onDelete: "RESTRICT" });
    }
};
