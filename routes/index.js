const { Router } = require("express");

function createRouter() {
    const router = Router();
    router.get("/login", (req, res) => req.user ? res.redirect("/") :
        res.render("login.html", { title: "로그인", authPage: true }));
    router.get("/register", (req, res) =>
        req.user ? res.redirect("/") :
            res.render("register.html", { title: "회원 가입", register: true, authPage: true }),
    );
    router.use((req, res, next) => (req.user ? next() : res.redirect("/login")));
    router.get("/", (req, res) => res.render("index.html", { title: "대시보드" }));
    for (const [url, title, page, restricted] of [
        ["reports", "고장 신고", "reports", false],
        ["facilities", "시설 관리", "facilities", false],
        ["categories", "고장 분류", "categories", false],
        ["work-orders", "정비 작업", "workOrders", false],
        ["users", "회원 목록", "users", true],
    ])
        router.get("/" + url, (req, res) => {
            if ((restricted && req.user.role !== "ADMIN") || (page === "workOrders" && req.user.role === "USER"))
                return res.status(403).render("error.html", {
                    title: "접근 제한",
                    message: "이 화면에 접근할 권한이 없습니다.",
                });
            res.render("manage.html", { title, page });
        });
    router.get("/reports/:id", (req, res) => res.render("report-detail.html", { title: "신고 상세" }));
    return router;
}

module.exports = createRouter();
