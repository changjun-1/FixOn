(async () => {
    const f = FixOn;
    try {
        const [stats, reports] = await Promise.all([
            f.api("/api/reports/stats"), f.api("/api/reports?size=5"),
        ]);
        document.getElementById("stats").innerHTML = [
            ["전체 신고", stats.total],
            ["접수·확인", stats.REPORTED + stats.CONFIRMED],
            ["처리 중", stats.IN_PROGRESS],
            ["해결 완료", stats.RESOLVED],
        ]
            .map(
                ([label, count]) =>
                    `<div class="stat"><span>${label}</span><strong>${count}<small>건</small></strong></div>`,
            )
            .join("");
        document.getElementById("recent").innerHTML = reports.data.length
            ? `<ul class="recent-reports">${reports.data.map((report) =>
                `<li><a href="/reports/${report.id}">
                    <span class="report-row-title"><strong>${f.escape(report.title)}</strong>
                    <small>${f.escape(report.Facility?.name)} · ${f.date(report.createdAt)}</small></span>
                    ${f.badge(report.status)}
                </a></li>`).join("")}</ul>`
            : '<p class="empty">등록된 신고가 없습니다.</p>';
    } catch (e) {
        f.notice(e.message, true);
        document.getElementById("stats").textContent = "현황을 불러오지 못했습니다.";
        document.getElementById("recent").textContent = "조회 실패";
    }
})();
