const { Model, DataTypes: D } = require("sequelize");

module.exports = class LoginAttempt extends Model {
    static init(sequelize) {
        return super.init({
            key: { type: D.STRING(64), primaryKey: true },
            attempts: { type: D.INTEGER, allowNull: false },
            expires: { type: D.DATE, allowNull: false },
        }, {
            sequelize, modelName: "LoginAttempt", tableName: "login_attempts",
            timestamps: false, indexes: [{ fields: ["expires"] }],
        });
    }
};
