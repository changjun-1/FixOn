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
const Session = require("./session");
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
    Session,
    ReportHistory,
};

function createDatabase(env = process.env.NODE_ENV || "development", isolated = true) {
    const config = require("../config/config")[env];
    if (!config) throw new Error("지원하지 않는 NODE_ENV");
    if (!config.username) throw new Error(".env에 DB_USER를 설정하세요.");
    const sequelize = new Sequelize(config.database, config.username, config.password, config);
    const db = { sequelize };
    for (const [name, BaseModel] of Object.entries(models)) {
        // Separate model classes keep independent test connections isolated.
        db[name] = isolated ? class extends BaseModel {} : BaseModel;
        db[name].init(sequelize);
    }
    for (const Model of Object.values(db))
        if (typeof Model.associate === "function") Model.associate(db);
    return db;
}

module.exports = createDatabase(process.env.NODE_ENV || "development", false);
module.exports.createDatabase = createDatabase;
