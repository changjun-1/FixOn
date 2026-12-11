const { createHmac } = require("crypto");
const { htmlForm } = require("../routes/helpers");

const windowMs = 10 * 60 * 1000;
const maxAttempts = 20;

function limitLocalLogin(db) {
    return async (req, res, next) => {
        const now = Date.now();
        const expires = (Math.floor(now / windowMs) + 1) * windowMs;
        const key = createHmac("sha256", process.env.SECRET)
            .update(`${req.ip}:${expires}`).digest("hex");
        try {
            const allowed = await db.sequelize.transaction(async (transaction) => {
                await db.sequelize.query(
                    "INSERT INTO login_attempts (`key`, attempts, expires) VALUES (?, 0, ?) ON DUPLICATE KEY UPDATE attempts = attempts",
                    { replacements: [key, new Date(expires)], transaction },
                );
                const row = await db.LoginAttempt.findByPk(key, { transaction, lock: transaction.LOCK.UPDATE });
                if (row.attempts >= maxAttempts) return false;
                await row.increment("attempts", { transaction });
                return true;
            });
            if (allowed) return next();
            res.setHeader("Retry-After", Math.ceil((expires - now) / 1000));
            const message = "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.";
            if (htmlForm(req)) return next(Object.assign(new Error(message), { status: 429 }));
            res.status(429).json({ error: message });
        } catch (error) {
            next(error);
        }
    };
}

module.exports = limitLocalLogin;
