const { Op } = require("sequelize");
const { createDatabase } = require("../models");
(async () => {
    const db = createDatabase();
    try {
        const where = { expires: { [Op.lt]: new Date() } };
        console.log(
            "만료 세션 정리:",
            await db.Session.destroy({ where }),
        );
        console.log("만료 로그인 제한 기록 정리:", await db.LoginAttempt.destroy({ where }));
    } finally {
        await db.sequelize.close();
    }
})().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
