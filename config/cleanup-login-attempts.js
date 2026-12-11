const { Op } = require("sequelize");
const db = require("../models");

async function cleanupLoginAttempts() {
    const where = { expires: { [Op.lt]: new Date() } };
    const removed = await db.LoginAttempt.destroy({ where });
    console.log("만료 로그인 제한 기록 정리:", removed);
}

cleanupLoginAttempts().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
}).finally(() => db.sequelize.close());
