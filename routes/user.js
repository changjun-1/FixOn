const { Router } = require("express");
const bcrypt = require("bcrypt");
const { loginHandler, logoutHandler } = require("./auth");
const { login, admin, Op, wrap, text, fail, enumeration } = require("./helpers");

function createRouter(db, passport) {
    const router = Router();
    router.get("/csrf", (req, res) => res.json({ csrfToken: req.session.csrf }));
    router.post(
        "/register",
        wrap(async (req, res) => {
            const id = text(req.body.id, "아이디", 100),
                name = text(req.body.name, "이름", 40),
                password = text(req.body.password, "비밀번호", 72);
            if (
                !/^[A-Za-z0-9_.@-]{3,100}$/.test(id) ||
                password.length < 8 ||
                Buffer.byteLength(password) > 72
            )
                fail(
                    400,
                    "아이디는 영문·숫자 등 3자 이상, 비밀번호는 8자 이상·72바이트 이하입니다.",
                );
            const user = await db.User.create({
                id,
                name,
                password: await bcrypt.hash(password, 12),
                role: "USER",
            });
            res.status(201).json({ id: user.id, name: user.name, role: user.role });
        }),
    );
    // Keep the existing JSON API URLs while sharing the /auth handlers.
    router.post("/login", loginHandler(passport));
    router.post("/logout", login, logoutHandler);
    router.get("/me", login, (req, res) => res.json(req.user));
    router.route("/")
        .get(
            admin,
            wrap(async (req, res) =>
                res.json({
                    data: await db.User.findAll({
                        attributes: ["id", "name", "role"],
                        order: [["name", "ASC"]],
                    }),
                }),
            ),
        )
        .patch(
            admin,
            wrap(async (req, res) => {
                const id = text(req.body.id, "아이디", 100);
                const role = enumeration(req.body.role, ["USER", "TECHNICIAN"], "권한");
                await db.sequelize.transaction(async (transaction) => {
                    const user = await db.User.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
                    if (!user) fail(404, "회원을 찾을 수 없습니다.");
                    if (user.role === "ADMIN") fail(409, "관리자 권한은 이 화면에서 변경할 수 없습니다.");
                    if (role === "USER" && user.role !== role) {
                        const active = await db.WorkAssignment.count({
                            where: { userId: id },
                            include: [{ association: "workOrder", where: { status: { [Op.notIn]: ["COMPLETED", "CANCELLED"] } } }],
                            transaction,
                        });
                        if (active) fail(409, "진행 중인 작업의 배정을 정리한 뒤 권한을 변경하세요.");
                    }
                    await user.update({ role }, { transaction });
                });
                res.json({ id, role });
            }),
        );
    return router;
}

module.exports = createRouter(require("../models"), require("passport"));
module.exports.createRouter = createRouter;
