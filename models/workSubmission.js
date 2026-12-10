const { Model, DataTypes: D } = require("sequelize");

module.exports = class WorkSubmission extends Model {
    static init(sequelize) {
        return super.init({
            resolutionNote: { type: D.TEXT, allowNull: false },
        }, { sequelize, modelName: "WorkSubmission", tableName: "work_submissions" });
    }

    static associate(db) {
        this.belongsTo(db.WorkOrder, { foreignKey: { name: "workOrderId", allowNull: false }, onDelete: "RESTRICT" });
        this.hasMany(db.StockMovement, { as: "stockMovements", foreignKey: "submissionId" });
        this.hasOne(db.WorkReview, { as: "review", foreignKey: "submissionId", constraints: false });
        this.belongsTo(db.User, { as: "submitter", foreignKey: { name: "submitterId", allowNull: true }, onDelete: "RESTRICT" });
    }
};
