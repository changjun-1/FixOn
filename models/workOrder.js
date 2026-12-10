const { Model, DataTypes: D } = require("sequelize");

module.exports = class WorkOrder extends Model {
    static init(sequelize) {
        return super.init(
            {
                reportId: { type: D.INTEGER, allowNull: false },
                dueAt: { type: D.DATE, allowNull: false },
                status: {
                    type: D.STRING(20),
                    allowNull: false,
                    defaultValue: "OPEN",
                },
                resolutionNote: D.TEXT,
                completedAt: D.DATE,
                assigneeId: {
                    type: D.VIRTUAL,
                    get() { return this.getDataValue("assignments")?.find((item) => item.role === "LEAD")?.userId ?? null; },
                },
                assignee: {
                    type: D.VIRTUAL,
                    get() { return this.getDataValue("assignments")?.find((item) => item.role === "LEAD")?.user ?? null; },
                },
            },
            { sequelize, modelName: "WorkOrder", tableName: "work_orders", paranoid: true, indexes: [{ name: "work_orders_report_lookup", fields: ["reportId"] }] },
        );
    }

    static associate(db) {
        this.hasMany(db.WorkAssignment, { foreignKey: "workOrderId", as: "assignments" });
        // Separate alias so filtering by one worker does not trim the displayed team.
        this.hasMany(db.WorkAssignment, { foreignKey: "workOrderId", as: "assignmentFilter", constraints: false });
        this.hasMany(db.WorkDependency, { foreignKey: "workOrderId", as: "dependencies" });
        this.hasMany(db.WorkDependency, { foreignKey: "prerequisiteId", as: "dependents", constraints: false });
        this.hasMany(db.WorkPartUsage, { foreignKey: "workOrderId", as: "partsUsed" });
        this.hasMany(db.WorkReview, { foreignKey: "workOrderId", as: "reviews" });
        this.belongsTo(db.Report, { foreignKey: "reportId" });
        this.hasMany(db.WorkSubmission, { foreignKey: "workOrderId", as: "submissions" });
    }
};
