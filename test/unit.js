const { expect } = require("chai");
const { Model } = require("sequelize");
const { createDatabase } = require("../models");

describe("Unit Test", () => {
    it("모델 클래스는 DB 연결별로 분리되고 테이블 관계를 유지한다", async () => {
        const first = createDatabase("test");
        const second = createDatabase("test");
        try {
            expect(require("../models").User).to.equal(require("../models/user"));
            expect(require("../models/user").prototype instanceof Model).to.equal(true);
            expect(first.User).not.to.equal(second.User);
            expect(first.User.sequelize).to.equal(first.sequelize);
            expect(second.User.sequelize).to.equal(second.sequelize);
            expect(first.Report.getTableName()).to.equal("reports");
            expect(first.Report.associations.WorkOrders.target).to.equal(first.WorkOrder);
            expect(first.Report.associations.ReportHistories.target).to.equal(first.ReportHistory);
            expect(first.WorkOrder.rawAttributes.reportId.unique).to.be.undefined;
            expect(first.ReportHistory.rawAttributes.reportId.onDelete).to.equal("CASCADE");
        } finally {
            await Promise.all([first.sequelize.close(), second.sequelize.close()]);
        }
    });

    it("app.js와 라우터는 직접 가져올 수 있고 앱 생성 함수도 제공한다", () => {
        const app = require("../app");
        expect(typeof app).to.equal("function");
        expect(typeof app.createApp).to.equal("function");
        expect(typeof app.get("port")).to.equal("number");
        expect(Array.isArray(require("../routes/auth").stack)).to.equal(true);
        expect(Array.isArray(require("../routes/user").stack)).to.equal(true);
    });
});
