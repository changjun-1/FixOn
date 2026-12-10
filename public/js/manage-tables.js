(() => {
    const f = FixOn;
    const { esc, button } = FixOnManagement;
    function actions(primary, secondary) {
        if (!secondary) return primary || "—";
        return `<div class="row-actions">${primary}<details class="row-menu">
            <summary>더보기</summary><div>${secondary}</div>
        </details></div>`;
    }

    function accountLabel(id) {
        const social = /^oauth:(google|kakao):([0-9a-f]{64})$/i.exec(id);
        if (!social) return esc(id);
        const provider = social[1].toLowerCase() === "kakao" ? "카카오" : "Google";
        return `${provider} · ${esc(social[2].slice(-6))}`;
    }

    function table(kind, admin, rows) {
        if (kind === "reports")
            return f.table(["번호", "신고 제목", "시설", "상태", "정비 진행", "우선순위", "등록일", "관리"], rows.map((r) => {
                const progress = r.workProgress;
                const workStatus = progress?.total
                    ? `${esc(progress.completed)}/${esc(progress.total)} 완료${progress.overdue ? ` · ${esc(progress.overdue)}건 지연` : ""}`
                    : "작업 없음";
                const action = actions(
                    admin && ["REPORTED", "CONFIRMED", "IN_PROGRESS"].includes(r.status)
                        ? button("create-work", r.id, "작업 생성") : "",
                    (admin || r.status === "REPORTED"
                        ? button("edit", r.id, "수정") + button("delete", r.id, "삭제", true) : "") +
                    (admin ? button("status", r.id, "상태 변경") + button("priority", r.id, "우선순위 변경") : ""),
                );
                return [
                    esc(r.id), `<a href="/reports/${esc(r.id)}">${esc(r.title)}</a>`,
                    esc(r.Facility?.name), f.badge(r.status), workStatus, f.badge(r.priority), f.date(r.createdAt), action,
                ];
            }));
        if (kind === "facilities")
            return f.table(
                ["번호", "시설명", "위치", "유형", "활성", "관리"],
                rows.map((r) => [
                    esc(r.id),
                    esc(r.name),
                    esc(r.building + " " + r.room),
                    esc(r.facilityType),
                    r.active ? "활성" : "비활성",
                    actions(button("related-reports", r.id, "신고 보기"),
                        button("history", r.id, "정비 이력") +
                        (admin ? button("edit", r.id, "수정") + button("delete", r.id, "삭제", true) : "")),
                ]),
            );
        if (kind === "categories")
            return f.table(
                ["번호", "코드", "분류명", "설명", "활성", "관리"],
                rows.map((r) => [
                    esc(r.id),
                    esc(r.code),
                    esc(r.name),
                    esc(r.description),
                    r.active ? "활성" : "비활성",
                    actions(button("related-reports", r.id, "신고 보기"),
                        admin ? button("edit", r.id, "수정") +
                            button("toggle", r.id, r.active ? "비활성화" : "활성화") +
                            button("delete", r.id, "삭제", true) : ""),
                ]),
            );
        if (kind === "workOrders")
            return f.table(["번호", "신고", "상태", "배정 인원", "선행 작업", "처리 기한", "관리"], rows.map((r) => {
                const statusAction = { SUBMITTED: "결과 검수", ASSIGNED: "작업 시작", IN_PROGRESS: "결과 제출" };
                const shouldStart = ["ASSIGNED", "IN_PROGRESS"].includes(r.status) || (admin && r.status === "SUBMITTED");
                const needsAssignee = admin && r.status === "OPEN";
                const detail = button("work-detail", r.id, "작업 상세");
                const action = actions(
                    needsAssignee ? button("assignee", r.id, "담당자 배정") :
                        shouldStart ? button("status", r.id, statusAction[r.status]) : detail,
                    (needsAssignee || shouldStart ? detail : "") +
                    (admin && !["COMPLETED", "CANCELLED", "SUBMITTED"].includes(r.status) ? button("edit", r.id, "수정") : "") +
                    (admin ? button("stock", r.id, "부품 입고") + button("delete", r.id, "삭제", true) : "") +
                    (admin && ["OPEN", "ASSIGNED"].includes(r.status) ? button("dependencies", r.id, "선행 작업") : "") +
                    (admin && r.status === "ASSIGNED" ? button("assignee", r.id, "담당자 변경") : "") +
                    (admin && ["OPEN", "CANCELLED"].includes(r.status) ? button("status", r.id, r.status === "OPEN" ? "작업 취소" : "작업 재개") : ""),
                );
                const assignees = (r.assignments || []).map((item) => item.user?.name).filter(Boolean).join(", ");
                const overdue = !["COMPLETED", "CANCELLED"].includes(r.status) && new Date(r.dueAt) < new Date();
                return [
                    esc(r.id), `<a href="/reports/${esc(r.reportId)}">${esc(r.Report?.title || "연결된 신고")}</a>`,
                    f.badge(r.status), esc(assignees || r.assignee?.name || "미배정"),
                    (r.dependencies || []).map((item) =>
                        `#${esc(item.prerequisiteId)} ${item.prerequisite?.status === "COMPLETED" ? "승인" : "대기"}`).join("<br>") || "—",
                    f.date(r.dueAt) + (overdue ? ' <span class="badge URGENT">기한 초과</span>' : ""),
                    action,
                ];
            }));
        return f.table(
            ["계정", "이름", "역할", "권한 관리"],
            rows.map((r) => [accountLabel(r.id), esc(r.name), f.badge(r.role), r.role === "ADMIN" ? "—" : button("member-role", r.id, "권한 변경")]),
        );
    }
    FixOnManagement.table = table;
})();
