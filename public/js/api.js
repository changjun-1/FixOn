window.FixOn = {
    labels: {
        REPORTED: "접수",
        CONFIRMED: "확인",
        IN_PROGRESS: "진행 중",
        RESOLVED: "해결 완료",
        REJECTED: "반려",
        OPEN: "작업 대기",
        ASSIGNED: "담당자 배정",
        SUBMITTED: "검수 대기",
        COMPLETED: "작업 완료",
        CANCELLED: "취소",
        LOW: "낮음",
        NORMAL: "보통",
        HIGH: "높음",
        URGENT: "긴급",
        USER: "일반 사용자",
        ADMIN: "관리자",
        TECHNICIAN: "정비 담당자",
    },
    escape(v) {
        return String(v ?? "").replace(
            /[&<>"']/g,
            (c) =>
                ({
                    "&": "&amp;",
                    "<": "&lt;",
                    ">": "&gt;",
                    '"': "&quot;",
                    "'": "&#39;",
                })[c],
        );
    },
    badge(v) {
        return `<span class="badge ${this.escape(v)}">${this.escape(this.labels[v] || v)}</span>`;
    },
    notice(message, error = false) {
        const el = document.getElementById("notice");
        el.textContent = message;
        el.className = error ? "error" : "";
    },
    async api(url, options = {}) {
        const response = await fetch(url, {
            ...options,
            headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]').content,
                ...options.headers,
            },
        });
        const data = response.status === 204 ? null : await response.json();
        if (!response.ok) {
            if (response.status === 401 && !url.endsWith("/login"))
                this.notice("세션이 만료되었습니다. 로그인 화면에서 다시 로그인하세요.", true);
            const error = new Error(data?.error || "요청을 처리할 수 없습니다.");
            error.code = data?.code;
            error.details = data?.details;
            throw error;
        }
        if (data?.csrfToken)
            document.querySelector('meta[name="csrf-token"]').content = data.csrfToken;
        return data;
    },
    async all(url, onFirstPage) {
        let result = [],
            page = 0,
            pages;
        do {
            const data = await this.api(
                url + (url.includes("?") ? "&" : "?") + `size=100&page=${page}`,
            );
            if (page === 0 && onFirstPage) onFirstPage(data);
            result.push(...data.data);
            pages = data.pagination.totalPages;
            page++;
        } while (page < pages);
        return result;
    },
    date(value) {
        return value ? new Date(value).toLocaleString("ko-KR") : "—";
    },
    table(headers, rows) {
        return rows.length
            ? `<table><thead><tr>${headers.map((h) => `<th scope="col">${this.escape(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v, index) => `<td data-label="${this.escape(headers[index])}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`
            : '<div class="empty">등록된 데이터가 없습니다.</div>';
    },
    workRelations(work) {
        const workers = (work.assignments || []).map((item) =>
            `${item.user?.name || item.userId} (${item.role === "LEAD" ? "담당" : "지원"})`);
        const prerequisites = (work.dependencies || []).map((item) =>
            `#${item.prerequisiteId} · ${this.labels[item.prerequisite?.status] || "대기"}`);
        const dependents = (work.dependents || []).map(({ workOrder }) =>
            `#${workOrder.id} · ${this.labels[workOrder.status]}${workOrder.dueAt ? " · 기한 " + this.date(workOrder.dueAt) : ""}`);
        const parts = (work.partsUsed || []).map((item) => `${item.part?.name || item.partId} ${item.quantity}개`);
        const reviewText = (item) =>
            `${item.decision === "APPROVED" ? "승인" : "반려"} · ${item.reviewer?.name || item.reviewerId}${item.comment ? " · " + item.comment : ""}`;
        const submissions = (work.submissions || []).map((item, index) => {
            const stock = (item.stockMovements || []).map((entry) => `${entry.part?.name || entry.partId} ${entry.quantity}개`);
            const result = item.review ? reviewText(item.review) : "검수 대기";
            return `${index + 1}차 · ${item.submitter?.name || "제출자 미기록"} · ${this.date(item.createdAt)} · ${item.resolutionNote} · ${result}${stock.length ? " · 사용 부품 " + stock.join(", ") : ""}`;
        });
        const legacyReviews = (work.reviews || []).filter((item) => !item.submissionId).map(reviewText);
        const rows = [
            ["배정 인원", workers], ["선행 작업", prerequisites],
            ...(work.dependents ? [["후속 작업", dependents]] : []),
            ["사용 부품", parts], ["제출·검수 이력", submissions],
            ...(legacyReviews.length ? [["이전 검수 기록", legacyReviews]] : []),
        ];
        return `<dl>${rows.map(([label, values]) =>
            `<dt>${label}</dt><dd>${values.length ? values.map((value) => this.escape(value)).join("<br>") : "—"}</dd>`).join("")}</dl>`;
    },
};
document.addEventListener("DOMContentLoaded", () => {
    for (const a of document.querySelectorAll("nav a"))
        if (a.pathname === location.pathname || (a.pathname !== "/" && location.pathname.startsWith(a.pathname + "/"))) {
            a.classList.add("active");
            if (a.pathname === location.pathname) a.setAttribute("aria-current", "page");
        }
    document.getElementById("logout")?.addEventListener("click", async () => {
        try {
            await FixOn.api("/api/users/logout", { method: "POST", body: "{}" });
            location.href = "/login";
        } catch (e) {
            FixOn.notice(e.message, true);
        }
    });
});
