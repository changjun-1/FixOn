const passport = require("passport");
const db = require("../models");
const local = require("./local");
const kakao = require("./kakao");

module.exports = () => {
    passport.serializeUser((user, done) => done(null, user.id));
    passport.deserializeUser(async (id, done) => {
        try {
            const user = await db.User.findByPk(id, { attributes: ["id", "name", "role"] });
            done(null, user ? { id: user.id, name: user.name, role: user.role } : false);
        } catch (error) {
            done(error);
        }
    });
    local(passport, db);
    kakao(passport, db);
};
