(async () => {
    const f = FixOn,
        root = document.getElementById("manager"),
        kind = root.dataset.page,
        admin = root.dataset.role === "ADMIN";
    const path = {
        reports: "reports",
        facilities: "facilities",
        categories: "categories",
        workOrders: "work-orders",
        users: "users",
    }[kind];
    const base = "/api/" + path,
        editor = document.getElementById("editor"),
        panel = document.getElementById("editor-panel");
    let page = 0,
        records = [],
        filters = {},
        facilities = [],
        categories = [],
        users = [],
        parts = [],
        editing = null,
        suffix = "",
        mode = "",
        stockRequestId = null,
        editorTrigger = null;
    const { esc, options, statuses, select, field } = FixOnManagement;
    const reportStates = ["REPORTED", "CONFIRMED", "IN_PROGRESS", "RESOLVED", "REJECTED"],
        workStates = ["OPEN", "ASSIGNED", "IN_PROGRESS", "SUBMITTED", "COMPLETED", "CANCELLED"];
    function checklist(name, title, items, selected) {
        const choices = items.map(([id, label]) =>
            `<label><input type="checkbox" name="${name}" value="${esc(id)}" ${selected.includes(id) ? "checked" : ""}>${esc(label)}</label>`).join("");
        return `<fieldset class="choice-list wide"><legend>${title}</legend>
            ${choices || '<p class="muted">선택할 항목이 없습니다.</p>'}
        </fieldset>`;
    }

    function partRow() {
        return `<div class="part-row" data-part-row>
            <select aria-label="사용한 부품" data-part><option value="">부품 선택</option>
            ${parts.map((part) => `<option value="${esc(part.id)}">${esc(part.name)} · 재고 ${esc(part.stock)}개</option>`).join("")}</select>
            <input type="number" min="1" step="1" placeholder="수량" aria-label="사용 수량" data-quantity>
            <button type="button" class="secondary" data-remove-part>제거</button>
        </div>`;
    }

    function partFields() {
        return `<details class="wide editor-options"><summary>추가로 사용한 부품</summary>
            ${parts.length ? `<div data-parts>${partRow()}</div><button type="button" class="secondary" data-add-part>다른 부품 추가</button>`
                : '<p class="muted">등록된 부품이 없습니다.</p>'}
        </details>`;
    }

    function showOperationError(error) {
        let message = error.message;
        if (error.code === "FACILITY_HAS_OPEN_WORK")
            message += ` (미해결 신고 ${error.details.openReports}건 · 미완료 작업 ${error.details.openWorkOrders}건)`;
        if (["WORK_HAS_DEPENDENTS", "PREREQUISITE_CANCELLED"].includes(error.code))
            message += ` (작업 ${error.details.workOrderIds.map((id) => "#" + id).join(", ")})`;
        f.notice(message, true);
    }

    function open(title, html, actionMode, record = null, endpoint = "") {
        editorTrigger = document.activeElement;
        mode = actionMode;
        editing = record;
        suffix = endpoint;
        const submitLabel = kind === "reports" && !record && actionMode !== "create-work" ? "신고 접수" : "저장";
        editor.innerHTML = html + `<div class="wide"><button type="submit">${submitLabel}</button></div>`;
        document.getElementById("editor-title").textContent = title;
        panel.hidden = false;
        if (record)
            for (const element of editor.elements) {
                if (
                    !element.name ||
                    record[element.name] === undefined ||
                    record[element.name] === null
                )
                    continue;
                let value = record[element.name];
                if (element.type === "datetime-local") {
                    const d = new Date(value);
                    value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                }
                element.value = String(value);
            }
        panel.scrollIntoView({ behavior: "smooth", block: "start" });
        editor.querySelector("input:not([type=hidden]), select, textarea")?.focus({ preventScroll: true });
    }
    async function references() {
        if (kind === "reports")
            [facilities, categories] = await Promise.all([
                f.all("/api/facilities"),
                f.all("/api/categories"),
            ]);
        if (kind === "workOrders" && admin) users = (await f.api("/api/users")).data;
    }
    function form(record = null) {
        FixOnManagement.form({ kind, facilities, categories, open, editor }, record);
    }
    function table(rows) {
        return FixOnManagement.table(kind, admin, rows);
    }
    async function load() {
        document.getElementById("table").textContent = "불러오는 중…";
        try {
            const data = await f.api(
                base + "?" + new URLSearchParams({ ...filters, page, size: 10 }),
            );
            const p = data.pagination;
            if (!data.data.length && page > 0 && page >= p?.totalPages) {
                page = Math.max(0, p.totalPages - 1);
                return load();
            }
            records = data.data;
            document.getElementById("table").innerHTML = table(records);
            document.getElementById("pagination").innerHTML = p
                ? `<button id="prev" class="secondary" ${page === 0 ? "disabled" : ""}>이전</button><span>${page + 1} / ${Math.max(1, p.totalPages)} · 전체 ${p.total}건</span><button id="next" class="secondary" ${page + 1 >= p.totalPages ? "disabled" : ""}>다음</button>`
                : "";
            document.getElementById("prev")?.addEventListener("click", () => {
                page--;
                load();
            });
            document.getElementById("next")?.addEventListener("click", () => {
                page++;
                load();
            });
            if (kind === "workOrders") {
                const s = await f.api(base + "/summary");
                parts = s.parts;
                let summary = document.getElementById("work-summary");
                if (!summary) {
                    summary = document.createElement("p");
                    summary.id = "work-summary";
                    summary.className = "muted";
                    document.querySelector(".heading").append(summary);
                }
                let inventory = document.getElementById("work-inventory");
                if (!inventory) {
                    inventory = document.createElement("details");
                    inventory.id = "work-inventory";
                    inventory.className = "muted";
                    summary.after(inventory);
                }
                inventory.innerHTML = `<summary>부품 재고 보기 (${parts.length}종)</summary>
                    ${parts.length ? `<ul>${parts.map((part) =>
                        `<li>${esc(part.code)} · ${esc(part.name)} · ${esc(part.stock)}개</li>`).join("")}</ul>`
                        : "<p>등록된 부품이 없습니다.</p>"}`;
                summary.textContent = `전체 ${s.total}건 · 진행 중 ${s.IN_PROGRESS}건 · 완료 ${s.COMPLETED}건 · 기한 초과 ${s.overdue}건`;
            }
        } catch (e) {
            document.getElementById("table").textContent = "데이터를 불러오지 못했습니다.";
            f.notice(e.message, true);
        }
    }
    async function related(url, title, work = false) {
        let recurrence;
        const rows = await f.all(url, (page) => { recurrence = page.recurrence; });
        document.getElementById("related-title").textContent = title;
        const summary = recurrence ? `<h3>최근 ${esc(recurrence.periodDays)}일 고장 현황</h3>` +
            f.table(["고장 분류", "신고", "미해결", "최근 완료 작업", "수리 후 재신고"], recurrence.categories.map((category) => {
                const latest = category.latestCompletedWork;
                const repeat = category.latestRepeatReport;
                const elapsed = repeat?.daysAfterRepair ? `${esc(repeat.daysAfterRepair)}일 뒤 재신고` : "24시간 이내 재신고";
                return [esc(category.categoryName), esc(category.reportCount), esc(category.unresolvedCount),
                    latest ? `<a href="/reports/${esc(latest.reportId)}">${esc(latest.resolutionNote || "작업 #" + latest.id)}</a><small>${f.date(latest.completedAt)}</small>` : "—",
                    repeat ? `<a href="/reports/${esc(repeat.reportId)}">${elapsed}</a><small><a href="/reports/${esc(repeat.previousReportId)}">이전 정비 보기</a></small>` : "—"];
            })) + "<h3>정비 작업 이력</h3>" : "";
        document.getElementById("related-content").innerHTML = summary + (work
            ? f.table(
                  ["작업 번호", "신고", "상태", "기한", "처리 결과"],
                  rows.map((r) => [
                      esc(r.id),
                      `<a href="/reports/${esc(r.reportId)}">${esc(r.Report?.title || "#" + r.reportId)}</a>${r.Report?.Category ? `<small>${esc(r.Report.Category.name)}</small>` : ""}`,
                      f.badge(r.status),
                      f.date(r.dueAt),
                      esc(r.resolutionNote || "—"),
                  ]),
              )
            : f.table(
                  ["신고 번호", "제목", "시설 · 분류", "상태"],
                  rows.map((r) => [
                      esc(r.id),
                      `<a href="/reports/${r.id}">${esc(r.title)}</a>`,
                      [r.Facility?.name, r.Category?.name].filter(Boolean).map(esc).join(" · ") || "—",
                      f.badge(r.status),
                  ]),
              ));
        document.getElementById("related").hidden = false;
        document.getElementById("related").scrollIntoView({ behavior: "smooth" });
    }
    document.getElementById("table").addEventListener("click", async (e) => {
        const b = e.target.closest("[data-action]");
        if (!b) return;
        const action = b.dataset.action,
            record = records.find((x) => String(x.id) === b.dataset.id);
        b.disabled = true;
        try {
            if (action === "member-role")
                open("회원 권한 변경", field("role", "역할", "select",
                    statuses(["USER", "TECHNICIAN"])), "save", record);
            if (action === "edit") {
                await references();
                form(record);
            }
            if (action === "delete") {
                const message = kind === "workOrders"
                    ? "이 작업을 목록에서 삭제할까요? 처리 이력과 이미 사용한 재고 기록은 보존됩니다."
                    : kind === "reports" && admin
                        ? "이 신고와 연결된 정비 작업을 목록에서 삭제할까요? 처리 이력은 보존됩니다."
                        : "삭제할까요? 연결된 기록이 있으면 삭제할 수 없습니다.";
                if (!confirm(message)) return;
                await f.api(base + "/" + record.id, kind === "workOrders"
                    ? { method: "PATCH", body: JSON.stringify({ archive: true }) }
                    : { method: "DELETE" });
                f.notice("삭제했습니다.");
                await load();
            }
            if (action === "toggle") {
                await f.api(base + "/" + record.id + "/active", {
                    method: "PATCH",
                    body: JSON.stringify({ active: !record.active }),
                });
                f.notice("활성 여부를 변경했습니다.");
                await load();
            }
            if (action === "priority")
                open(
                    "우선순위 변경",
                    field(
                        "priority",
                        "우선순위",
                        "select",
                        statuses(["LOW", "NORMAL", "HIGH", "URGENT"]),
                    ),
                    "save",
                    record,
                    "/priority",
                );
            if (action === "status") {
                let values;
                if (kind === "reports")
                    values =
                        { REPORTED: ["CONFIRMED", "REJECTED"], CONFIRMED: ["REJECTED"] }[
                            record.status
                        ] || [];
                else
                    values =
                        {
                            OPEN: ["CANCELLED"],
                            ASSIGNED: ["IN_PROGRESS", "CANCELLED"],
                            IN_PROGRESS: ["SUBMITTED", "CANCELLED"],
                            SUBMITTED: ["COMPLETED", "IN_PROGRESS"],
                            CANCELLED: ["OPEN"],
                        }[record.status] || [];
                if (kind === "workOrders" && !admin)
                    values = values.filter((value) => ["IN_PROGRESS", "SUBMITTED"].includes(value) && record.status !== "SUBMITTED");
                if (!values.length)
                    throw new Error(
                        "직접 변경할 수 있는 상태가 없습니다. 정비 작업에서 진행하세요.",
                    );
                if (kind === "workOrders" && record.status === "SUBMITTED") {
                    const work = await f.api(base + "/" + record.id);
                    const submission = work.submissions?.at(-1);
                    if (work.status !== "SUBMITTED" || !submission)
                        throw new Error("작업 상태가 변경되었습니다. 목록을 새로고침하세요.");
                    open("작업 검수",
                        `<p class="wide">제출본 #${esc(submission.id)} · ${esc(submission.submitter?.name || "제출자 미기록")}</p>` +
                        `<p class="wide description">${esc(submission.resolutionNote)}</p>` +
                        field("status", "검수 결과", "select", [["COMPLETED", "승인"], ["IN_PROGRESS", "반려 · 재작업"]]) +
                        field("comment", "검수 의견 (반려 시 필수)", "textarea", null, false),
                        "review", { id: work.id, submissionId: submission.id }, "/status");
                    return;
                }
                open(
                    "상태 변경",
                    field("status", "변경할 상태", "select", statuses(values)) +
                        (kind === "workOrders" && record.status === "IN_PROGRESS"
                            ? field("resolutionNote", "처리 결과 (제출 시 필수)", "textarea", null, false) +
                              partFields()
                            : ""),
                    "save",
                    record,
                    "/status",
                );
            }
            if (action === "assignee") {
                await references();
                const technicians = users.filter((user) => user.role === "TECHNICIAN");
                const selected = record.assignments.filter((item) => item.role === "SUPPORT").map((item) => item.userId);
                open("담당자 배정",
                    field("assigneeId", "대표 담당자", "select", options(technicians)) +
                    checklist("supportIds", "지원 담당자 (선택)", options(technicians), selected),
                    "assignment", record, "/assignee");
            }
            if (action === "dependencies") {
                const siblings = await f.all(base + "?reportId=" + encodeURIComponent(record.reportId));
                const candidates = siblings.filter((item) => item.id !== record.id)
                    .map((item) => [item.id, `작업 #${item.id} · ${f.labels[item.status]}${item.dueAt ? " · " + f.date(item.dueAt) : ""}`]);
                open("먼저 완료할 작업 지정",
                    checklist("prerequisiteIds", "같은 신고의 선행 작업", candidates,
                        record.dependencies.map((item) => item.prerequisiteId)),
                    "dependencies", record);
            }
            if (action === "stock") {
                stockRequestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
                    (byte) => byte.toString(16).padStart(2, "0")).join("");
                open("부품 입고",
                    field("stockCode", "부품 코드") + field("stockName", "부품 이름") +
                    field("stockQuantity", "수량", "number"), "save", record);
            }
            if (action === "related-reports")
                await related(base + "/" + record.id + "/reports", "관련 신고");
            if (action === "history")
                await related(
                    base + "/" + record.id + "/maintenance-history",
                    "시설 정비 이력",
                    true,
                );
            if (action === "create-work") {
                open(
                    "이 신고로 정비 작업 생성",
                    field("reportId", "신고 번호", "number") +
                        field("dueAt", "처리 기한", "datetime-local"),
                    "create-work",
                );
                editor.elements.reportId.value = record.id;
                editor.elements.reportId.readOnly = true;
            }
            if (action === "work-detail") {
                const r = await f.api(base + "/" + record.id);
                document.getElementById("related-title").textContent = `정비 작업 #${r.id}`;
                document.getElementById("related-content").innerHTML =
                    `<dl><dt>신고</dt><dd>${esc(r.Report?.title)}</dd><dt>상태</dt><dd>${f.badge(r.status)}</dd><dt>담당자</dt><dd>${esc(r.assignee?.name || "미배정")}</dd><dt>기한</dt><dd>${f.date(r.dueAt)}</dd><dt>처리 결과</dt><dd class="description">${esc(r.resolutionNote || "미기록")}</dd><dt>완료 일시</dt><dd>${f.date(r.completedAt)}</dd></dl>${f.workRelations(r)}`;
                const relatedPanel = document.getElementById("related");
                relatedPanel.hidden = false;
                relatedPanel.scrollIntoView({ behavior: "smooth", block: "start" });
                document.getElementById("close-related").focus({ preventScroll: true });
            }
        } catch (error) {
            showOperationError(error);
        } finally {
            b.disabled = false;
        }
    });
    editor.addEventListener("click", (event) => {
        if (event.target.closest("[data-add-part]"))
            editor.querySelector("[data-parts]").insertAdjacentHTML("beforeend", partRow());
        if (event.target.closest("[data-remove-part]"))
            event.target.closest("[data-part-row]").remove();
    });
    editor.addEventListener("submit", async (e) => {
        e.preventDefault();
        const b = editor.querySelector("button[type=submit]");
        b.disabled = true;
        try {
            const formData = new FormData(editor);
            const data = Object.fromEntries(formData);
            if (mode === "assignment") data.supportIds = formData.getAll("supportIds").filter((id) => id !== data.assigneeId);
            if (mode === "dependencies") data.prerequisiteIds = formData.getAll("prerequisiteIds");
            if (data.status === "SUBMITTED") {
                data.parts = [...editor.querySelectorAll("[data-part-row]")].map((row) => {
                    const partId = row.querySelector("[data-part]").value;
                    const quantity = row.querySelector("[data-quantity]").value;
                    if (!partId && !quantity) return null;
                    if (!partId || !/^[1-9]\d*$/.test(quantity)) throw new Error("부품과 사용 수량을 함께 입력하세요.");
                    return { partId, quantity };
                }).filter(Boolean);
            }
            if (mode === "review") data.submissionId = editing.submissionId;
            if (data.stockCode !== undefined) {
                data.stockReceipt = { requestId: stockRequestId, code: data.stockCode, name: data.stockName, quantity: data.stockQuantity };
                for (const key of ["stockCode", "stockName", "stockQuantity"]) delete data[key];
            }
            for (const k of ["facilityId", "categoryId", "reportId"])
                if (data[k]) data[k] = Number(data[k]);
            if (data.active !== undefined) data.active = data.active === "true";
            if (data.dueAt) data.dueAt = new Date(data.dueAt).toISOString();
            for (const key of ["description", "resolutionNote"])
                if (data[key] === "") delete data[key];
            if (kind === "users") data.id = editing.id;
            const url =
                kind === "users" ? base :
                mode === "create-work"
                    ? "/api/work-orders"
                    : base + (editing ? "/" + editing.id + suffix : "");
            const saved = await f.api(url, {
                method: editing ? "PATCH" : "POST",
                body: JSON.stringify(data),
            });
            if (kind === "reports" && !editing && mode !== "create-work") {
                location.href = "/reports/" + encodeURIComponent(saved.id);
                return;
            }
            panel.hidden = true;
            f.notice("저장했습니다.");
            await load();
        } catch (error) {
            showOperationError(error);
        } finally {
            b.disabled = false;
        }
    });
    function closeEditor() {
        panel.hidden = true;
        editorTrigger?.focus();
    }
    document.getElementById("close-editor").onclick = closeEditor;
    panel.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeEditor();
    });
    document.getElementById("close-related").onclick = () => {
        document.getElementById("related").hidden = true;
    };
    document.getElementById("new-button").hidden = !(
        kind === "reports" ||
        (admin && kind !== "users")
    );
    document.getElementById("new-button").textContent = {
        reports: "고장 신고하기", facilities: "시설 등록", categories: "분류 등록", workOrders: "작업 생성",
    }[kind] || "등록";
    document.getElementById("new-button").onclick = async () => {
        try {
            await references();
            form();
        } catch (e) {
            f.notice(e.message, true);
        }
    };
    const filterForm = document.getElementById("filters");
    const query = new URLSearchParams(location.search);
    const requestedStatus = query.get("status");
    if ((kind === "reports" ? reportStates : kind === "workOrders" ? workStates : []).includes(requestedStatus))
        filters.status = requestedStatus;
    const linkedReport = kind === "workOrders" && admin ? query.get("reportId") : null;
    if (linkedReport && /^[1-9][0-9]*$/.test(linkedReport)) {
        const heading = document.getElementById("list-context");
        heading.hidden = false;
        const back = document.createElement("a");
        back.href = "/reports/" + linkedReport;
        back.textContent = "신고 #" + linkedReport + " 상세로 돌아가기";
        heading.replaceChildren(back);
    }
    if (kind !== "users") {
        try {
            await references();
            let advanced = "";
            let html =
                kind === "categories"
                    ? ""
                    : '<input name="keyword" placeholder="검색어를 입력하세요" aria-label="검색어">';
            if (kind === "reports")
                html += select("status", "전체 상태", statuses(reportStates));
            if (kind === "reports")
                advanced += select(
                        "priority",
                        "전체 우선순위",
                        statuses(["LOW", "NORMAL", "HIGH", "URGENT"]),
                    ) +
                    select("facilityId", "전체 시설", options(facilities)) +
                    select("categoryId", "전체 분류", options(categories));
            if (kind === "facilities")
                advanced +=
                    '<input name="building" placeholder="건물" aria-label="건물"><input name="room" placeholder="호실" aria-label="호실">' +
                    select("active", "전체 활성 상태", [
                        ["true", "활성"],
                        ["false", "비활성"],
                    ]);
            if (kind === "categories")
                html += select("active", "전체 활성 상태", [
                    ["true", "활성"],
                    ["false", "비활성"],
                ]);
            if (kind === "workOrders")
                html += select("status", "전체 상태", statuses(workStates));
            if (kind === "workOrders" && admin)
                advanced += select("assigneeId", "전체 담당자", options(users));
            filterForm.innerHTML =
                html +
                '<button type="submit">검색</button><button type="reset" class="secondary">초기화</button>' +
                (kind === "workOrders"
                    ? '<a class="button" href="/work-orders?overdue=true">기한 초과만 보기</a>'
                    : "") +
                (advanced ? `<details class="advanced-filters"><summary>상세 필터</summary><div>${advanced}</div></details>` : "");
            if (filters.status) {
                filterForm.elements.status.defaultValue = filters.status;
                filterForm.elements.status.value = filters.status;
            }
            if (linkedReport && /^[1-9][0-9]*$/.test(linkedReport)) {
                const field = document.createElement("input");
                field.type = "hidden";
                field.name = "reportId";
                field.defaultValue = linkedReport;
                filterForm.append(field);
                filters.reportId = linkedReport;
            }
        } catch (e) {
            f.notice(e.message, true);
        }
    }
    filterForm.addEventListener("submit", (e) => {
        e.preventDefault();
        filters = Object.fromEntries([...new FormData(filterForm)].filter(([, v]) => v));
        page = 0;
        load();
    });
    filterForm.addEventListener("reset", () => {
        filters = filterForm.elements.reportId ? { reportId: filterForm.elements.reportId.value } : {};
        page = 0;
        load();
    });
    if (kind === "workOrders" && new URLSearchParams(location.search).get("overdue")) {
        try {
            await related(base + "/overdue", "기한 초과 미완료 작업", true);
        } catch (e) {
            f.notice(e.message, true);
        }
    }
    await load();
    if (kind === "reports" && query.get("new") === "1")
        document.getElementById("new-button").click();
})();
