process.env.NODE_ENV = "test";
require("dotenv").config({ quiet: true });
process.env.SECRET = process.env.SECRET || "fixon-test-only-secret-at-least-32-characters";

const { expect } = require("chai");
const { Model } = require("sequelize");
const db = require("../models");

describe("Unit Test", () => {
    it("모델은 같은 테스트 연결에서 초기화되고 테이블 관계를 유지한다", () => {
        expect(db.sequelize.getDatabaseName()).to.equal("fixon_test");
        expect(db.User).to.equal(require("../models/user"));
        expect(db.User.prototype instanceof Model).to.equal(true);
        expect(db.User.sequelize).to.equal(db.sequelize);
        expect(db.Report.getTableName()).to.equal("reports");
        expect(db.Report.associations.WorkOrders.target).to.equal(db.WorkOrder);
        expect(db.Report.associations.ReportHistories.target).to.equal(db.ReportHistory);
        expect(db.WorkOrder.rawAttributes.reportId.unique).to.be.undefined;
        expect(db.ReportHistory.rawAttributes.reportId.onDelete).to.equal("CASCADE");
    });

    it("app.js와 라우터는 직접 가져올 수 있고 Express 앱과 라우터를 내보낸다", () => {
        const app = require("../app");
        expect(typeof app).to.equal("function");
        expect(app.createApp).to.be.undefined;
        expect(typeof app.get("port")).to.equal("number");
        expect(Array.isArray(require("../routes/auth").stack)).to.equal(true);
        expect(Array.isArray(require("../routes/user").stack)).to.equal(true);
    });
});
