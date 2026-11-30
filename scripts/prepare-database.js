const { prepareWorkSchema, migrateWorkData } = require("./migrate-work-submissions");
const migrateWorkOrders = require("./migrate-work-orders");

async function prepareDatabase(db) {
    await db.sequelize.authenticate();
    await prepareWorkSchema(db.sequelize);
    await db.sequelize.sync({ force: false });
    await migrateWorkData(db.sequelize);
    await migrateWorkOrders(db.sequelize);
}

if (require.main === module) {
    const db = require("../models");
    prepareDatabase(db)
        .then(() => console.log("DB 준비 완료:", db.sequelize.getDatabaseName()))
        .catch((error) => {
            console.error("DB 준비 실패:", error.message);
            process.exitCode = 1;
        })
        .finally(() => db.sequelize.close());
}

module.exports = prepareDatabase;
