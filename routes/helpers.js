const { Op, literal } = require("sequelize");
const crypto = require("crypto");
const login = (req, res, next) =>
    req.isAuthenticated() ? next() : res.status(401).json({ error: "로그인이 필요합니다." });
const admin = (req, res, next) =>
    login(req, res, () =>
        req.user.role === "ADMIN"
            ? next()
            : res.status(403).json({ error: "관리자 권한이 필요합니다." }),
    );

function htmlForm(req) {
    const path = req.originalUrl.split("?", 1)[0];
    return req.method === "POST" && req.body?.form === "html" &&
        req.is("application/x-www-form-urlencoded") &&
        ["/auth/login", "/auth/logout", "/api/users/register"].includes(path);
}

function csrf(req, res, next) {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString("hex");
    res.locals.csrf = req.session.csrf;
    const form = htmlForm(req);
    const token = form ? req.body._csrf : req.get("X-CSRF-Token");
    if (
        !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
        token !== req.session.csrf
    ) {
        if (form) return next(Object.assign(new Error("보안 토큰을 확인하고 다시 시도하세요."), { status: 403 }));
        return res.status(403).json({ error: "보안 토큰을 확인하고 다시 시도하세요." });
    }
    next();
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function fail(status, message, { code, details } = {}) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    error.details = details;
    throw error;
}

function text(v, name, max = 100, optional = false) {
    if (optional && v === undefined) return undefined;
    if (typeof v !== "string" || !v.trim() || v.trim().length > max)
        fail(400, `${name}: 1~${max}자 문자열이 필요합니다.`);
    return v.trim();
}

function id(v) {
    if (!/^\d+$/.test(String(v)) || Number(v) < 1 || !Number.isSafeInteger(Number(v)))
        fail(400, "올바른 ID가 필요합니다.");
    return Number(v);
}

function enumeration(v, values, label) {
    if (!values.includes(v)) fail(400, `${label}: ${values.join(", ")} 중 선택하세요.`);
    return v;
}

function date(v) {
    if (typeof v !== "string" || !v.trim() || !Number.isFinite(Date.parse(v)))
        fail(400, "올바른 기한이 필요합니다.");
    return new Date(v);
}

function bool(v) {
    if (typeof v !== "boolean") fail(400, "활성 여부는 Boolean이어야 합니다.");
    return v;
}

async function get(Model, value, options = {}) {
    const row = await Model.findByPk(id(value), options);
    if (!row) fail(404, "대상을 찾을 수 없습니다.");
    return row;
}

function page(q) {
    const p = q.page === undefined ? 0 : Number(q.page),
        size = q.size === undefined ? 10 : Number(q.size);
    if (!Number.isInteger(p) || p < 0 || !Number.isInteger(size) || size < 1 || size > 100)
        fail(400, "page는 0 이상, size는 1~100 정수여야 합니다.");
    return { p, size, offset: p * size };
}

async function list(Model, req, res, where = {}, include = [], serialize = (row) => row, { prepareRows, metadata } = {}) {
    const { p, size, offset } = page(req.query);
    const sorts = { newest: ["createdAt", "DESC"], oldest: ["createdAt", "ASC"] };
    const order = sorts[req.query.sort || "newest"];
    if (!order) fail(400, "sort는 newest 또는 oldest입니다.");
    const { rows, count } = await Model.findAndCountAll({
        where,
        include,
        distinct: true,
        limit: size,
        offset,
        order: [order, ["id", order[1]]],
    });
    if (prepareRows) await prepareRows(rows);
    const extra = metadata ? await metadata() : {};
    res.json({
        ...extra,
        data: rows.map(serialize),
        pagination: {
            page: p,
            size,
            total: count,
            totalPages: Math.ceil(count / size),
        },
    });
}

function keyword(v) {
    return { [Op.like]: "%" + text(v, "keyword", 100) + "%" };
}

const reportPriorities = ["LOW", "NORMAL", "HIGH", "URGENT"];
const reportStates = ["REPORTED", "CONFIRMED", "IN_PROGRESS", "RESOLVED", "REJECTED"];

function reportScope(user) {
    return user.role === "ADMIN" ? {} : { userId: user.id };
}

function reportListWhere(user, query) {
    const where = reportScope(user);
    if (query.keyword) {
        const pattern = keyword(query.keyword);
        where[Op.or] = [{ title: pattern }, { description: pattern }];
    }
    for (const key of ["facilityId", "categoryId"]) {
        if (query[key]) where[key] = id(query[key]);
    }
    if (query.status) where.status = enumeration(query.status, reportStates, "상태");
    if (query.priority) where.priority = enumeration(query.priority, reportPriorities, "우선순위");
    return where;
}

function reportRelations() {
    return [{ association: "Facility" }, { association: "Category" }];
}

const overdueCondition = "`WorkOrder`.`status` NOT IN ('COMPLETED', 'CANCELLED') AND `WorkOrder`.`dueAt` < UTC_TIMESTAMP(3)";
const overdueFilter = literal(overdueCondition);
const overdueCount = [literal(`SUM(CASE WHEN ${overdueCondition} THEN 1 ELSE 0 END)`), "overdue"];

// Only business fields enter the history; credentials and provider tokens never do.
function reportSnapshot(report) {
    return { status: report.status, priority: report.priority };
}

function workSnapshot(work, report) {
    return {
        status: work.status,
        reportStatus: report.status,
        assigneeId: work.assigneeId || null,
        dueAt: work.dueAt,
        resolutionNote: work.resolutionNote || null,
    };
}

async function recordHistory(db, actor, reportId, action, before, after, transaction, workOrderId = null) {
    return db.ReportHistory.create({
        reportId, actorId: actor.id, actorName: actor.name,
        action, before, after, workOrderId,
    }, { transaction });
}

function workRelations({ summary = false, actor } = {}) {
    const userFields = ["id", "name"];
    const includes = [
        { association: "assignments", separate: true, include: [{ association: "user", attributes: userFields }] },
        { association: "dependencies", separate: true, include: [{ association: "prerequisite", attributes: ["id", "status"] }] },
    ];
    if (summary) return includes;
    if (actor) includes.push({
        association: "dependents", separate: true, order: [["workOrderId", "ASC"]],
        include: [{
            association: "workOrder", required: true, attributes: ["id", "status", "dueAt"],
            include: actor.role === "ADMIN" ? [] : [{
                association: "assignmentFilter", required: true, attributes: [], where: { userId: actor.id },
            }],
        }],
    });
    return [...includes,
        { association: "partsUsed", separate: true, include: ["part"] },
        {
            association: "submissions", separate: true, order: [["id", "ASC"]],
            include: [
                { association: "submitter", attributes: userFields },
                { association: "review", include: [{ association: "reviewer", attributes: userFields }] },
                {
                    association: "stockMovements", separate: true, order: [["id", "ASC"]],
                    attributes: ["id", "partId", "quantity"],
                    include: [{ association: "part", attributes: ["id", "code", "name"] }],
                },
            ],
        },
        { association: "reviews", separate: true, where: { submissionId: null },
            include: [{ association: "reviewer", attributes: userFields }] },
    ];
}

function workDetail(work) {
    const data = work.toJSON();
    data.reviews = [...data.reviews, ...data.submissions.map((submission) => submission.review).filter(Boolean)]
        .sort((left, right) => left.id - right.id);
    return data;
}

module.exports = {
    htmlForm,
    reportPriorities,
    reportStates,
    reportScope,
    reportListWhere,
    reportRelations,
    overdueFilter,
    overdueCount,
    reportSnapshot,
    workSnapshot,
    recordHistory,
    workRelations,
    workDetail,
    login,
    admin,
    csrf,
    isLoggedIn: login,
    isNotLoggedIn: (req, res, next) => req.isAuthenticated() ? res.redirect("/") : next(),
    Op,
    wrap,
    fail,
    text,
    id,
    enumeration,
    date,
    bool,
    get,
    list,
    keyword,
};
