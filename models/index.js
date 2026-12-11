const { Sequelize } = require("sequelize");
const User = require("./user");
const Facility = require("./facility");
const Category = require("./category");
const Report = require("./report");
const WorkOrder = require("./workOrder");
const WorkAssignment = require("./workAssignment");
const WorkDependency = require("./workDependency");
const Part = require("./part");
const WorkPartUsage = require("./workPartUsage");
const StockMovement = require("./stockMovement");
const WorkSubmission = require("./workSubmission");
const WorkReview = require("./workReview");
const LoginAttempt = require("./loginAttempt");
const ReportHistory = require("./reportHistory");

const models = {
    User,
    Facility,
    Category,
    Report,
    WorkOrder,
    WorkAssignment,
    WorkDependency,
    Part,
    WorkPartUsage,
    StockMovement,
    WorkSubmission,
    WorkReview,
    LoginAttempt,
    ReportHistory,
};

const env = process.env.NODE_ENV || "development";
const config = require("../config/config")[env];
if (!config) throw new Error("지원하지 않는 NODE_ENV");
if (!config.username) throw new Error(".env에 DB_USER를 설정하세요.");

const sequelize = new Sequelize(config.database, config.username, config.password, config);
const db = { sequelize, ...models };

for (const Model of Object.values(models)) Model.init(sequelize);
for (const Model of Object.values(models)) {
    if (typeof Model.associate === "function") Model.associate(db);
}

module.exports = db;
