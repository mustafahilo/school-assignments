/* =====================================================================
   منصة التواصل المدرسي — الكود المشترك لكل المدارس (shared/app.js)
   الإعدادات في config.js داخل مجلد كل مدرسة (window.SCHOOL_CONFIG)
   ===================================================================== */
(function () {
  if (!window.SCHOOL_CONFIG || !window.SCHOOL_CONFIG.slug || !window.SCHOOL_CONFIG.supabaseUrl) {
    document.body.innerHTML = '<div style="padding:24px;font-family:sans-serif">تعذّر التحميل: ملف الإعدادات config.js غير موجود في مجلد هذه المدرسة.</div>';
    throw new Error("SCHOOL_CONFIG missing");
  }
})();

    const CFG = window.SCHOOL_CONFIG || {};
    const SUPABASE_URL = CFG.supabaseUrl;
    const SUPABASE_ANON_KEY = CFG.supabaseKey;
    const VAPID_PUBLIC_KEY = CFG.vapidPublicKey || "";
    const ATTACHMENT_BUCKET = "attachments";
    const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
    const IRAQ_OFFSET_MS = 3 * 60 * 60 * 1000;
    const SCHOOL_SLUG = CFG.slug;
    const TOKEN_KEY = "motafawiqeen_token:" + SCHOOL_SLUG;

    let GRADES = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس"];
    let SECTIONS = ["أ", "ب"];
    let DAILY_RETENTION_DAYS = 7;
    let DAILY_RETENTION_MS = DAILY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const SESSION_IDLE_MS = 30 * 60 * 1000;
    const MAX_COMMENT_LENGTH = 250;
    let MAX_GUARDIAN_CHILDREN = 3;
    const GUARDIAN_PROFILE_KEY = "motafawiqeen_guardian_profile_v2:" + SCHOOL_SLUG;

    const SUPER_ADMIN_ID = "superadmin";
    const SCHOOL_ADMIN_ID = "admin";

    const FALLBACK_ACCOUNTS = [
      { id: SCHOOL_ADMIN_ID, teacher_name: "الإدارة المدرسية", subject: "الإدارة", pin: "990001", is_system_admin: false, is_admin: false, active: true },
      ...Array.from({ length: 50 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, "0");
        return {
          id: `t-${num}`,
          teacher_name: `مدرس ${num}`,
          subject: "مادة دراسية",
          pin: `10${num}`,
          is_system_admin: false,
          is_admin: false,
          active: true
        };
      })
    ];

    const state = {
      mode: "parent",
      postGrade: "الأول",
      postSection: "أ",
      posts: [],
      commentsByPost: {},
      openComments: {},
      expandedMail: {},
      guardianChildren: [],
      guardianDraftChildren: [],
      isEditingGuardian: false,
      activeChildFilterIndex: "ALL",
      activeSubjectFilter: "ALL",
      teacherAccounts: [...FALLBACK_ACCOUNTS],
      session: null,
      token: null,
      idleTimer: null,
      countdownTimer: null,
      pendingAttachment: null,
      isTrackerOpen: false
    };

    function formatTeacherRoleTitle(accOrSession) {
      if (!accOrSession) return "مدرس";
      if (accOrSession.isSystemAdmin || accOrSession.is_system_admin) return "مدير النظام";
      if (accOrSession.isSchoolAdmin || accOrSession.id === SCHOOL_ADMIN_ID) return "إدارة المدرسة";
      const subj = String(accOrSession.subject || "").trim();
      if (!subj || subj === "مادة دراسية") return "مدرس";
      return subj.startsWith("مدرس") ? subj : `مدرس ${subj}`;
    }

    function normalizeSubjectKey(rawSubject) {
      return String(rawSubject || "")
        .replace(/^مدرس\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function getIraqDayKey(isoString) {
      const ts = isoString ? Date.parse(isoString) : Date.now();
      if (Number.isNaN(ts)) return "";
      const iraqDate = new Date(ts + IRAQ_OFFSET_MS);
      const y = iraqDate.getUTCFullYear();
      const m = String(iraqDate.getUTCMonth() + 1).padStart(2, "0");
      const d = String(iraqDate.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    }

    function isPostedTodayIraq(post) {
      if (!post || !post.created_at) return false;
      return getIraqDayKey(post.created_at) === getIraqDayKey(new Date().toISOString());
    }

    function toggleDailyTrackerPanel() {
      state.isTrackerOpen = !state.isTrackerOpen;
      const bodyEl = document.getElementById("dailyTrackerBody");
      const btnEl = document.getElementById("toggleTrackerBtn");
      if (bodyEl) bodyEl.classList.toggle("hidden", !state.isTrackerOpen);
      if (btnEl) btnEl.textContent = state.isTrackerOpen ? "إخفاء المتابعة" : "📊 فتح المتابعة";
      if (state.isTrackerOpen) {
        renderDailyTeacherTracker();
      }
    }

    function populateTrackerFilterOptions(activeTeachers, todayClassPosts) {
      const gradeSel = document.getElementById("trackerGradeFilter");
      const subjSel = document.getElementById("trackerSubjectFilter");
      if (!gradeSel || !subjSel) return;

      const prevGrade = gradeSel.value || "ALL";
      const prevSubj = subjSel.value || "ALL";

      gradeSel.innerHTML = `<option value="ALL">كل الصفوف</option>` + GRADES.map(
        (g) => `<option value="${escapeHtml(g)}">الصف ${escapeHtml(g)}</option>`
      ).join("");
      gradeSel.value = GRADES.includes(prevGrade) ? prevGrade : "ALL";

      const subjectSet = new Set();
      for (const acc of activeTeachers) {
        const key = normalizeSubjectKey(acc.subject);
        if (key && key !== "مادة دراسية" && key !== "الإدارة") {
          subjectSet.add(key);
        }
      }
      for (const p of todayClassPosts) {
        const key = normalizeSubjectKey(p.subject);
        if (key && key !== "مادة دراسية" && key !== "واجب يومي" && key !== "تبليغ إداري") {
          subjectSet.add(key);
        }
      }

      const sortedSubjects = Array.from(subjectSet).sort((a, b) => a.localeCompare(b, "ar"));
      subjSel.innerHTML = `<option value="ALL">كل المواد</option>` + sortedSubjects.map(
        (s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`
      ).join("");
      subjSel.value = sortedSubjects.includes(prevSubj) ? prevSubj : "ALL";
    }

    function renderDailyTeacherTracker() {
      const card = document.getElementById("dailyTrackerCard");
      if (!card) return;

      const canViewTracker = Boolean(state.session && (state.session.isSchoolAdmin || state.session.isSystemAdmin));
      card.classList.toggle("hidden", !canViewTracker);
      if (!canViewTracker) return;

      const activeTeachers = (state.teacherAccounts || []).filter((acc) => {
        if (!acc || acc.active === false) return false;
        if (acc.id === SUPER_ADMIN_ID || acc.id === SCHOOL_ADMIN_ID) return false;
        if (acc.is_system_admin || acc.is_admin) return false;
        return true;
      });

      const todayClassPosts = filterActivePosts(state.posts).filter(
        (p) => p.grade && p.grade !== "GENERAL" && isPostedTodayIraq(p)
      );

      populateTrackerFilterOptions(activeTeachers, todayClassPosts);

      const selectedGrade = (document.getElementById("trackerGradeFilter")?.value) || "ALL";
      const selectedSubject = (document.getElementById("trackerSubjectFilter")?.value) || "ALL";

      const filteredPosts = todayClassPosts.filter((p) => {
        const pGrade = normalizeGradeValue(p.grade);
        if (selectedGrade !== "ALL" && pGrade !== selectedGrade) return false;
        if (selectedSubject !== "ALL") {
          const pSubj = normalizeSubjectKey(p.subject);
          if (pSubj !== selectedSubject) return false;
        }
        return true;
      });

      const postsByTeacherId = new Map();
      for (const p of filteredPosts) {
        if (!p.teacher_id) continue;
        if (!postsByTeacherId.has(p.teacher_id)) {
          postsByTeacherId.set(p.teacher_id, []);
        }
        postsByTeacherId.get(p.teacher_id).push(p);
      }

      const candidateTeachers = activeTeachers.filter((acc) => {
        if (selectedSubject !== "ALL") {
          const accSubj = normalizeSubjectKey(acc.subject);
          const hasMatchingPost = postsByTeacherId.has(acc.id);
          return accSubj === selectedSubject || hasMatchingPost;
        }
        return true;
      });

      const postedItems = [];
      const notPostedItems = [];

      for (const acc of candidateTeachers) {
        const list = postsByTeacherId.get(acc.id) || [];
        const roleLabel = formatTeacherRoleTitle(acc);
        if (list.length > 0) {
          postedItems.push({
            id: acc.id,
            name: acc.teacher_name || acc.id,
            roleLabel,
            count: list.length
          });
        } else {
          notPostedItems.push({
            id: acc.id,
            name: acc.teacher_name || acc.id,
            roleLabel
          });
        }
      }

      const compactBadge = document.getElementById("trackerSummaryCompact");
      if (compactBadge) {
        compactBadge.textContent = `بلّغ: ${postedItems.length} • لم يبلّغ: ${notPostedItems.length}`;
      }

      document.getElementById("trackerPostedBadge").textContent = `✅ بلّغ اليوم: ${postedItems.length}`;
      document.getElementById("trackerNotPostedBadge").textContent = `⏳ لم يبلّغ اليوم: ${notPostedItems.length}`;
      document.getElementById("trackerPostedSubCount").textContent = `${postedItems.length} مدرس`;
      document.getElementById("trackerNotPostedSubCount").textContent = `${notPostedItems.length} مدرس`;

      const postedUl = document.getElementById("trackerPostedList");
      postedUl.innerHTML = postedItems.length
        ? postedItems.map((item) => `
            <li>
              <strong>${escapeHtml(item.name)}</strong>
              <span class="post-date">(${escapeHtml(item.roleLabel)} • ${item.count} ${item.count === 1 ? "تبليغ" : "تبليغات"})</span>
            </li>
          `).join("")
        : `<li class="post-date" style="list-style:none;padding:0;">لا يوجد تبليغ مسجل اليوم وفق التصفية المختارة.</li>`;

      const notPostedUl = document.getElementById("trackerNotPostedList");
      notPostedUl.innerHTML = notPostedItems.length
        ? notPostedItems.map((item) => `
            <li>
              <strong>${escapeHtml(item.name)}</strong>
              <span class="post-date">(${escapeHtml(item.roleLabel)})</span>
            </li>
          `).join("")
        : `<li class="post-date" style="list-style:none;padding:0;">جميع المدرسين المشمولين نشروا تبليغاً اليوم.</li>`;
    }

    function urlBase64ToUint8Array(base64String) {
      const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
      const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
      const rawData = window.atob(base64);
      return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)));
    }

    async function refreshPushUiStatus() {
      const btn = document.getElementById("enablePushBtn");
      if (!btn) return;

      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        btn.textContent = "🔔 تفعيل الإشعارات";
        btn.disabled = true;
        return;
      }

      if (Notification.permission === "denied") {
        btn.textContent = "🔔 تفعيل الإشعارات";
        return;
      }

      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub && Notification.permission === "granted") {
          btn.textContent = "🔔 تفعيل الإشعارات";
          btn.className = "btn btn-soft btn-sm";
        } else {
          btn.textContent = "🔔 تفعيل الإشعارات";
          btn.className = "btn btn-primary btn-sm";
        }
      } catch (_) {}
    }

    async function enablePushNotifications() {
      if (!VAPID_PUBLIC_KEY) {
        throw new Error("يرجى وضع مفتاح VAPID_PUBLIC_KEY الصحيح في الكود أولاً.");
      }

      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error("المتصفح الحالي لا يدعم إشعارات Web Push.");
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        throw new Error("لم يتم منح إذن الإشعارات من المتصفح.");
      }

      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
        });
      }

      const subJson = subscription.toJSON();
      const primaryChild = state.guardianChildren[0] || null;

      await sbRpc("school_push_subscribe", {
        p_slug: SCHOOL_SLUG,
        p_endpoint: subJson.endpoint,
        p_subscription: subJson,
        p_grade: primaryChild ? primaryChild.grade : null,
        p_section: primaryChild ? primaryChild.section : null,
        p_user_role: "parent"
      });

      await refreshPushUiStatus();
    }

    async function handleEnablePush() {
      const fb = document.getElementById("pushFeedback");
      const btn = document.getElementById("enablePushBtn");
      if (btn) btn.disabled = true;
      if (fb) fb.innerHTML = "";

      try {
        await enablePushNotifications();
        if (fb) {
          fb.innerHTML = `<div class="alert alert-success">تم تفعيل الإشعارات الفورية وحفظ اشتراك جهازك بنجاح.</div>`;
        }
      } catch (err) {
        if (fb) {
          fb.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message || "تعذر تفعيل الإشعارات.")}</div>`;
        }
      } finally {
        if (btn) btn.disabled = false;
        refreshPushUiStatus();
      }
    }

    function isSystemAdminAccount(acc) {
      if (!acc) return false;
      if (acc.id === SUPER_ADMIN_ID || acc.is_system_admin || acc.isSystemAdmin) return true;
      if (acc.id === SCHOOL_ADMIN_ID && acc.is_admin) {
        const hasDedicatedSuperAdmin = state.teacherAccounts.some((t) => t.id === SUPER_ADMIN_ID);
        return !hasDedicatedSuperAdmin;
      }
      return false;
    }

    function cleanStudentName(raw) {
      return String(raw || "")
        .replace(/^ولي\s*أمر\s*(الطالب|الطلاب)\s*[:：\-–]*\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    function hasFullStudentName(raw) {
      const cleaned = cleanStudentName(raw);
      const parts = cleaned.split(" ").filter((p) => p.length >= 2);
      return parts.length >= 2 && cleaned.length >= 5;
    }

    function normalizeGradeValue(rawGrade) {
      const val = String(rawGrade || "").replace(/^الصف\s*/i, "").trim();
      return GRADES.includes(val) ? val : GRADES[0];
    }

    function normalizeSectionValue(rawSection) {
      const val = String(rawSection || "").replace(/^شعبة\s*/i, "").trim();
      return SECTIONS.includes(val) ? val : SECTIONS[0];
    }

    function loadSavedGuardianProfile() {
      try {
        const raw = localStorage.getItem(GUARDIAN_PROFILE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .map((item) => ({
            name: cleanStudentName(item && item.name ? item.name : ""),
            grade: normalizeGradeValue(item && item.grade ? item.grade : GRADES[0]),
            section: normalizeSectionValue(item && item.section ? item.section : SECTIONS[0])
          }))
          .filter((item) => hasFullStudentName(item.name))
          .slice(0, MAX_GUARDIAN_CHILDREN);
      } catch (_) {
        return [];
      }
    }

    function saveGuardianProfileToStorage(childrenList) {
      const normalized = (childrenList || [])
        .map((item) => ({
          name: cleanStudentName(item.name),
          grade: normalizeGradeValue(item.grade),
          section: normalizeSectionValue(item.section)
        }))
        .filter((item) => hasFullStudentName(item.name))
        .slice(0, MAX_GUARDIAN_CHILDREN);

      state.guardianChildren = normalized;
      state.activeChildFilterIndex = "ALL";
      state.activeSubjectFilter = "ALL";
      try {
        localStorage.setItem(GUARDIAN_PROFILE_KEY, JSON.stringify(normalized));
      } catch (_) {}
      return normalized;
    }

    function formatGuardianGreeting(childrenList) {
      const list = childrenList || [];
      if (list.length === 0) return "مرحباً، ولي الأمر";
      if (list.length === 1) {
        return `مرحباً، ولي أمر الطالب: ${list[0].name}`;
      }
      const names = list.map((c) => c.name).join("، ");
      return `مرحباً، ولي أمر الطلاب: ${names}`;
    }

    function formatGuardianAuthorTag(childrenList) {
      const list = childrenList || [];
      if (list.length === 0) return "ولي أمر";
      if (list.length === 1) {
        return `ولي أمر الطالب: ${list[0].name}`;
      }
      return `ولي أمر الطلاب: ${list.map((c) => c.name).join("، ")}`;
    }

    function renderGuardianSetupCard() {
      const setupCard = document.getElementById("guardianSetupCard");
      const contentArea = document.getElementById("guardianContentArea");
      const hasSavedProfile = state.guardianChildren.length > 0;
      const shouldShowSetup = !hasSavedProfile || state.isEditingGuardian;

      setupCard.classList.toggle("hidden", !shouldShowSetup);
      contentArea.classList.toggle("hidden", shouldShowSetup);

      if (!shouldShowSetup) {
        refreshPushUiStatus();
        return;
      }

      if (state.guardianDraftChildren.length === 0) {
        state.guardianDraftChildren = hasSavedProfile
          ? state.guardianChildren.map((c) => ({ ...c }))
          : [{ name: "", grade: GRADES[0], section: SECTIONS[0] }];
      }

      const cancelBtn = document.getElementById("guardianCancelEditBtn");
      cancelBtn.classList.toggle("hidden", !hasSavedProfile);

      const addBtn = document.getElementById("guardianAddChildBtn");
      addBtn.classList.toggle("hidden", state.guardianDraftChildren.length >= MAX_GUARDIAN_CHILDREN);

      const rowsContainer = document.getElementById("guardianDraftRows");
      rowsContainer.innerHTML = "";

      state.guardianDraftChildren.forEach((child, idx) => {
        const gradeOptionsHtml = GRADES.map(
          (g) => `<option value="${escapeHtml(g)}" ${child.grade === g ? "selected" : ""}>الصف ${escapeHtml(g)}</option>`
        ).join("");

        const sectionOptionsHtml = SECTIONS.map(
          (s) => `<option value="${escapeHtml(s)}" ${child.section === s ? "selected" : ""}>شعبة ${escapeHtml(s)}</option>`
        ).join("");

        const removeBtnHtml = state.guardianDraftChildren.length > 1
          ? `<button class="btn btn-danger btn-sm" type="button" onclick="removeGuardianDraftChild(${idx})">حذف</button>`
          : `<span class="post-date" style="padding: 5px 4px;">طالب أساسي</span>`;

        const orderLabel = idx === 0 ? "الأول" : idx === 1 ? "الثاني" : "الثالث";

        const rowEl = document.createElement("div");
        rowEl.className = "child-row-card";
        rowEl.innerHTML = `
          <div class="child-row-grid">
            <div>
              <label for="childNameInput-${idx}">اسم الطالب الكامل (${orderLabel})</label>
              <input
                id="childNameInput-${idx}"
                type="text"
                maxlength="80"
                value="${escapeHtml(child.name)}"
                placeholder="مثال: أحمد علي حسن"
                oninput="updateDraftChildField(${idx}, 'name', this.value)"
              />
            </div>
            <div>
              <label for="childGradeSelect-${idx}">المرحلة / الصف</label>
              <select id="childGradeSelect-${idx}" onchange="updateDraftChildField(${idx}, 'grade', this.value)">
                ${gradeOptionsHtml}
              </select>
            </div>
            <div>
              <label for="childSectionSelect-${idx}">الشعبة</label>
              <select id="childSectionSelect-${idx}" onchange="updateDraftChildField(${idx}, 'section', this.value)">
                ${sectionOptionsHtml}
              </select>
            </div>
            <div style="display: flex; align-items: flex-end;">
              ${removeBtnHtml}
            </div>
          </div>
        `;
        rowsContainer.appendChild(rowEl);
      });
    }

    function syncDraftFromDom() {
      state.guardianDraftChildren = state.guardianDraftChildren.map((child, idx) => {
        const nameEl = document.getElementById(`childNameInput-${idx}`);
        const gradeEl = document.getElementById(`childGradeSelect-${idx}`);
        const secEl = document.getElementById(`childSectionSelect-${idx}`);
        return {
          name: nameEl ? cleanStudentName(nameEl.value) : cleanStudentName(child.name),
          grade: gradeEl ? normalizeGradeValue(gradeEl.value) : normalizeGradeValue(child.grade),
          section: secEl ? normalizeSectionValue(secEl.value) : normalizeSectionValue(child.section)
        };
      });
    }

    function updateDraftChildField(idx, field, value) {
      if (!state.guardianDraftChildren[idx]) return;
      if (field === "name") {
        state.guardianDraftChildren[idx].name = value;
      } else if (field === "grade") {
        state.guardianDraftChildren[idx].grade = normalizeGradeValue(value);
      } else if (field === "section") {
        state.guardianDraftChildren[idx].section = normalizeSectionValue(value);
      }
    }

    function addGuardianDraftChild() {
      syncDraftFromDom();
      if (state.guardianDraftChildren.length >= MAX_GUARDIAN_CHILDREN) return;
      state.guardianDraftChildren.push({ name: "", grade: GRADES[0], section: SECTIONS[0] });
      renderGuardianSetupCard();
    }

    function removeGuardianDraftChild(idx) {
      syncDraftFromDom();
      if (state.guardianDraftChildren.length <= 1) return;
      state.guardianDraftChildren.splice(idx, 1);
      renderGuardianSetupCard();
    }

    function startGuardianEdit() {
      state.isEditingGuardian = true;
      state.guardianDraftChildren = state.guardianChildren.map((c) => ({ ...c }));
      document.getElementById("guardianSetupFeedback").innerHTML = "";
      renderGuardianSetupCard();
    }

    function cancelGuardianEdit() {
      if (state.guardianChildren.length === 0) return;
      state.isEditingGuardian = false;
      state.guardianDraftChildren = [];
      document.getElementById("guardianSetupFeedback").innerHTML = "";
      renderGuardianSetupCard();
      renderParentListsOnly();
    }

    function saveGuardianProfile() {
      syncDraftFromDom();
      const fb = document.getElementById("guardianSetupFeedback");

      const anyEntered = state.guardianDraftChildren.filter((c) => c.name.length > 0);
      if (anyEntered.length === 0) {
        fb.innerHTML = `<div class="alert alert-danger">يرجى كتابة الاسم الكامل للطالب (مثل: أحمد علي حسن) واختيار الصف والشعبة.</div>`;
        return;
      }

      const invalidChild = anyEntered.find((c) => !hasFullStudentName(c.name));
      if (invalidChild) {
        fb.innerHTML = `<div class="alert alert-danger">يُشترط كتابة الاسم الكامل للطالب (الاسم واسم الأب/الجد بوضوح) وليس الاسم الأول فقط.</div>`;
        return;
      }

      saveGuardianProfileToStorage(anyEntered.slice(0, MAX_GUARDIAN_CHILDREN));
      state.isEditingGuardian = false;
      state.guardianDraftChildren = [];
      fb.innerHTML = "";
      renderGuardianSetupCard();
      renderParentListsOnly();
    }

    /* التبليغات اليومية للصفوف تُحذف بعد 7 أيام بينما تبليغات الإدارة تبقى */
    function isDailyPostExpired(post) {
      if (!post || post.grade === "GENERAL") return false;
      const createdTime = Date.parse(post.created_at || post.createdAt || "");
      if (Number.isNaN(createdTime)) return false;
      return (Date.now() - createdTime) > DAILY_RETENTION_MS;
    }

    function filterActivePosts(rawPosts) {
      return (rawPosts || []).filter((post) => !isDailyPostExpired(post));
    }

    function formatDateAr(isoString) {
      if (!isoString) return "";
      const d = new Date(isoString);
      if (Number.isNaN(d.getTime())) return "";
      return d.toLocaleString("ar-IQ", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    }

    function escapeHtml(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    async function sbRpc(fnName, params = {}) {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
        method: "POST",
        headers: {
          "apikey": SUPABASE_ANON_KEY,
          "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(params || {})
      });
      if (!res.ok) {
        const raw = await res.text();
        let msg = raw;
        try { const j = JSON.parse(raw); msg = j.message || raw; } catch (_) {}
        throw new Error(msg || `RPC ${fnName} failed`);
      }
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (data && data.error) throw new Error(data.message || "خطأ في الخادم");
      return data;
    }

    async function cleanupExpiredDailyPosts() {
      try { await sbRpc("school_purge_expired"); } catch (_) {}
    }

    function applySchoolIdentity(school) {
      if (!school) return;
      if (Array.isArray(school.grades) && school.grades.length) GRADES = school.grades;
      if (Array.isArray(school.sections) && school.sections.length) SECTIONS = school.sections;
      if (school.retention_days) {
        DAILY_RETENTION_DAYS = school.retention_days;
        DAILY_RETENTION_MS = DAILY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      }
      if (school.max_children) MAX_GUARDIAN_CHILDREN = school.max_children;
      if (school.name) {
        document.title = `منصة التواصل المدرسي | ${school.name}`;
        document.querySelectorAll(".brand h1").forEach((el) => { el.textContent = school.name; });
      }
    }

    async function fetchPostsAndComments() {
      const feed = await sbRpc("school_feed", { p_slug: SCHOOL_SLUG });
      if (!feed) throw new Error("تعذر تحميل بيانات المدرسة");
      applySchoolIdentity(feed.school);
      state.posts = filterActivePosts(feed.posts || []);
      const grouped = {};
      for (const c of (feed.comments || [])) {
        if (!grouped[c.announcement_id]) grouped[c.announcement_id] = [];
        grouped[c.announcement_id].push(c);
      }
      state.commentsByPost = grouped;
    }

    async function loadAccountsMetadata() {
      if (!state.token) return;
      try {
        const data = await sbRpc("school_teachers_directory", { p_token: state.token });
        if (Array.isArray(data)) {
          state.teacherAccounts = data.map((row) => ({
            id: row.id,
            teacher_name: row.teacher_name,
            subject: row.subject || "",
            is_system_admin: row.id === SUPER_ADMIN_ID || Boolean(row.is_system_admin),
            is_admin: row.id === SCHOOL_ADMIN_ID ? false : Boolean(row.is_admin),
            active: row.active !== false
          }));
        }
      } catch (_) {}
    }

        function resetIdleTimer() {
      if (!state.session) return;
      state.session.expiresAt = Date.now() + SESSION_IDLE_MS;
      clearTimeout(state.idleTimer);
      state.idleTimer = setTimeout(() => {
        handleLogout("انتهت الجلسة تلقائياً بعد 30 دقيقة من عدم النشاط.");
      }, SESSION_IDLE_MS);
      updateSessionTimerText();
    }

    function updateSessionTimerText() {
      const el = document.getElementById("sessionTimerText");
      if (!el || !state.session) return;
      const remMs = Math.max(0, state.session.expiresAt - Date.now());
      const mins = Math.ceil(remMs / 60000);
      el.textContent = `الجلسة نشطة • قفل تلقائي خلال ${mins} دقيقة من الخمول`;
    }

    function applyTeacherDefaultSubjectIfNeeded(forceFill = false) {
      if (!state.session || state.session.isSystemAdmin || state.session.id === SCHOOL_ADMIN_ID) return;
      const subjInput = document.getElementById("postSubjectInput");
      if (!subjInput || !state.session.subject || state.session.subject === "مادة دراسية") return;
      if (forceFill || !subjInput.value.trim()) {
        subjInput.value = state.session.subject;
      }
    }

    function startSession(userObj) {
      try { if (state.token) sessionStorage.setItem(TOKEN_KEY, state.token); } catch (_) {}
      const isSystemAdmin = isSystemAdminAccount(userObj);
      const isSchoolAdmin = !isSystemAdmin && (userObj.id === SCHOOL_ADMIN_ID || Boolean(userObj.is_admin));
      const roleTitle = formatTeacherRoleTitle({
        ...userObj,
        isSystemAdmin,
        isSchoolAdmin
      });

      state.session = {
        id: userObj.id,
        name: userObj.teacher_name || userObj.name || userObj.id,
        subject: userObj.subject || "",
        roleTitle,
        isSystemAdmin,
        isSchoolAdmin,
        isAdmin: isSystemAdmin,
        expiresAt: Date.now() + SESSION_IDLE_MS
      };

      state.isTrackerOpen = false;
      const bodyEl = document.getElementById("dailyTrackerBody");
      const btnEl = document.getElementById("toggleTrackerBtn");
      if (bodyEl) bodyEl.classList.add("hidden");
      if (btnEl) btnEl.textContent = "📊 فتح المتابعة";

      document.getElementById("loginCard").classList.add("hidden");
      document.getElementById("dashboardArea").classList.remove("hidden");

      document.getElementById("sessionUserTitle").textContent = `مرحباً، ${state.session.name}`;
      const roleBadge = document.getElementById("sessionRoleBadge");
      roleBadge.textContent = roleTitle;
      roleBadge.className = isSystemAdmin
        ? "badge badge-general"
        : (isSchoolAdmin ? "badge badge-grade" : "badge badge-subject");

      const subjInput = document.getElementById("postSubjectInput");
      if (state.session.isSchoolAdmin) {
        subjInput.value = "تعميم إداري";
      } else if (!state.session.isSystemAdmin && state.session.subject && state.session.subject !== "مادة دراسية") {
        subjInput.value = state.session.subject;
      } else {
        subjInput.value = "";
      }

      document.getElementById("adminPanelCard").classList.toggle("hidden", !state.session.isSystemAdmin);

      clearInterval(state.countdownTimer);
      state.countdownTimer = setInterval(updateSessionTimerText, 15000);
      resetIdleTimer();

      renderDailyTeacherTracker();
      renderTeacherPosts();
      if (state.session.isSystemAdmin) {
        loadAdminTeachersTable();
      }
      loadAccountsMetadata().then(() => { if (state.session) renderDailyTeacherTracker(); });
    }

    function handleLogout(message = "") {
      try { if (state.token) sbRpc("school_logout", { p_token: state.token }); } catch (_) {}
      try { sessionStorage.removeItem(TOKEN_KEY); } catch (_) {}
      state.token = null;
      state.session = null;
      state.isTrackerOpen = false;
      clearTimeout(state.idleTimer);
      clearInterval(state.countdownTimer);
      clearPostAttachment();

      document.getElementById("dailyTrackerCard").classList.add("hidden");
      document.getElementById("dailyTrackerBody").classList.add("hidden");
      document.getElementById("dashboardArea").classList.add("hidden");
      document.getElementById("adminPanelCard").classList.add("hidden");
      document.getElementById("loginCard").classList.remove("hidden");
      document.getElementById("loginPinInput").value = "";

      const fb = document.getElementById("loginFeedback");
      fb.innerHTML = message ? `<div class="alert alert-info">${escapeHtml(message)}</div>` : "";
    }

    async function resolveAccountByPin(pin) {
      const res = await sbRpc("school_login", { p_slug: SCHOOL_SLUG, p_pin: pin });
      if (!res || !res.token || !res.teacher) return null;
      const t = res.teacher;
      state.token = res.token;
      return {
        id: t.id,
        teacher_name: t.name,
        subject: t.subject || "",
        is_system_admin: Boolean(t.is_system_admin),
        is_admin: Boolean(t.is_admin),
        active: t.active !== false
      };
    }

        async function handleLogin() {
      const pin = document.getElementById("loginPinInput").value.trim();
      const fb = document.getElementById("loginFeedback");
      const btn = document.getElementById("loginBtn");

      if (!pin) {
        fb.innerHTML = `<div class="alert alert-danger">يرجى إدخال الرمز السري.</div>`;
        return;
      }

      btn.disabled = true;
      fb.innerHTML = "";

      try {
        const authenticated = await resolveAccountByPin(pin);
        if (!authenticated) {
          fb.innerHTML = `<div class="alert alert-danger">الرمز السري غير صحيح أو الحساب غير نشط.</div>`;
          return;
        }

        startSession(authenticated);
      } catch (err) {
        fb.innerHTML = `<div class="alert alert-danger">تعذر التحقق من الدخول: ${escapeHtml(err.message)}</div>`;
      } finally {
        btn.disabled = false;
      }
    }

    function switchMode(mode) {
      state.mode = mode;
      document.getElementById("tabParent").classList.toggle("active", mode === "parent");
      document.getElementById("tabTeacher").classList.toggle("active", mode === "teacher");
      document.getElementById("parentView").classList.toggle("hidden", mode !== "parent");
      document.getElementById("teacherView").classList.toggle("hidden", mode !== "teacher");

      if (mode === "parent") {
        renderGuardianSetupCard();
        renderParentListsOnly();
        refreshPushUiStatus();
      } else if (!state.session) {
        setTimeout(() => {
          const pinInput = document.getElementById("loginPinInput");
          if (pinInput) pinInput.focus();
        }, 50);
      } else {
        resetIdleTimer();
        renderDailyTeacherTracker();
        renderTeacherPosts();
      }
    }

    function renderChipsGroup(containerId, items, activeValue, onSelect) {
      const container = document.getElementById(containerId);
      container.innerHTML = "";
      items.forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `chip ${item.value === activeValue ? "active" : ""}`;
        btn.textContent = item.label;
        btn.onclick = () => onSelect(item.value);
        container.appendChild(btn);
      });
    }

    function renderTeacherPostControls() {
      const gradeOptions = [
        ...GRADES.map((g) => ({ value: g, label: `الصف ${g}` })),
        { value: "GENERAL", label: "تعميم / نقاش عام" }
      ];

      renderChipsGroup(
        "postGradeChips",
        gradeOptions,
        state.postGrade,
        (val) => {
          state.postGrade = val;
          document.getElementById("postSectionWrapper").classList.toggle("hidden", val === "GENERAL");
          if (val !== "GENERAL") {
            applyTeacherDefaultSubjectIfNeeded(false);
          }
          renderTeacherPostControls();
        }
      );

      renderChipsGroup(
        "postSectionChips",
        SECTIONS.map((s) => ({ value: s, label: `شعبة ${s}` })),
        state.postSection,
        (val) => {
          state.postSection = val;
          applyTeacherDefaultSubjectIfNeeded(false);
          renderTeacherPostControls();
        }
      );
    }

    function canManagePost(post) {
      if (!state.session || !post) return false;
      if (state.session.isSystemAdmin) return true;
      return post.teacher_id === state.session.id;
    }

    function renderAttachmentBlock(post) {
      if (!post.attachment_url) return "";
      const safeUrl = escapeHtml(post.attachment_url);
      const isPdf = post.attachment_type === "pdf" || /\.pdf(\?|$)/i.test(post.attachment_url);
      if (isPdf) {
        return `
          <div class="attachment-box">
            <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm">
              📄 فتح / تحميل ملف PDF المرفق
            </a>
          </div>
        `;
      }
      return `
        <div class="attachment-box">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" title="اضغط لفتح الصورة بالحجم الكامل">
            <img src="${safeUrl}" alt="صورة مرفقة بالتبليغ" class="attachment-img" loading="lazy" />
          </a>
        </div>
      `;
    }

    function renderPostCard(post, options = {}) {
      const isGeneral = post.grade === "GENERAL";
      const comments = state.commentsByPost[post.id] || [];
      const isOpen = Boolean(state.openComments[post.id]);
      const isClosed = Boolean(post.comments_closed);
      const manageable = canManagePost(post);

      const targetBadge = isGeneral
        ? `<span class="badge badge-general">إدارة / تعميم عام</span>`
        : `<span class="badge badge-grade">الصف ${escapeHtml(post.grade)} — شعبة ${escapeHtml(post.section || "")}</span>`;

      const subjectBadge = post.subject
        ? `<span class="badge badge-subject">${escapeHtml(post.subject)}</span>`
        : "";

      const authorLabel = post.teacher_name ? `الناشر: ${escapeHtml(post.teacher_name)}` : "";
      const closedBadge = isClosed ? `<span class="badge badge-closed">التعليقات مغلقة</span>` : "";
      const attachTag = post.attachment_url ? `<span class="badge badge-grade">📎 مرفق</span>` : "";

      let manageButtonsHtml = "";
      if (options.showManageControls) {
        if (manageable) {
          manageButtonsHtml += `
            <button class="btn btn-warn btn-sm" type="button" onclick="handleToggleComments('${escapeHtml(post.id)}', ${!isClosed})">
              ${isClosed ? "فتح التعليقات" : "إغلاق التعليقات"}
            </button>
            <button class="btn btn-danger btn-sm" type="button" onclick="handleDeletePost('${escapeHtml(post.id)}')">
              حذف
            </button>
          `;
        } else {
          manageButtonsHtml += `<span class="post-date">منشور زميل</span>`;
        }
      }

      const commentsHtml = isOpen ? renderCommentsSection(post) : "";

      return `
        <article class="post-item ${isGeneral ? "post-item-general" : ""}">
          <div class="post-header">
            <div class="post-meta">
              ${targetBadge}
              ${subjectBadge}
              ${attachTag}
              ${closedBadge}
              ${authorLabel ? `<span class="post-date">${authorLabel}</span>` : ""}
            </div>
            <span class="post-date">${escapeHtml(formatDateAr(post.created_at))}</span>
          </div>
          <div class="post-body">${escapeHtml(post.body)}</div>
          ${renderAttachmentBlock(post)}
          <div class="post-footer">
            <button class="btn btn-soft btn-sm" type="button" onclick="toggleCommentsBox('${escapeHtml(post.id)}')">
              💬 استفسارات ومناقشات (${comments.length})
            </button>
            <div style="display: flex; gap: 5px; align-items: center;">
              ${manageButtonsHtml}
            </div>
          </div>
          ${commentsHtml}
        </article>
      `;
    }

    function renderMailRowCard(post) {
      const comments = state.commentsByPost[post.id] || [];
      const isExpanded = Boolean(state.expandedMail[post.id] || state.openComments[post.id]);
      const isClosed = Boolean(post.comments_closed);
      const manageable = canManagePost(post);

      const firstLine = String(post.body || "").split("\n")[0].trim();
      const preview = firstLine.length > 85 ? `${firstLine.slice(0, 85)}...` : firstLine;

      const manageButtonsHtml = manageable
        ? `
          <button class="btn btn-warn btn-sm" type="button" onclick="event.stopPropagation(); handleToggleComments('${escapeHtml(post.id)}', ${!isClosed})">
            ${isClosed ? "فتح" : "إغلاق"}
          </button>
          <button class="btn btn-danger btn-sm" type="button" onclick="event.stopPropagation(); handleDeletePost('${escapeHtml(post.id)}')">
            حذف
          </button>
        `
        : `<span class="post-date">زميل</span>`;

      const expandedHtml = isExpanded
        ? `
          <div class="mail-expanded-body">
            <div class="post-body">${escapeHtml(post.body)}</div>
            ${renderAttachmentBlock(post)}
            <div class="post-footer">
              <div class="post-date">الناشر: ${escapeHtml(post.teacher_name || "")} ${isClosed ? "• التعليقات مغلقة" : ""}</div>
              <div style="display: flex; gap: 5px; align-items: center;">
                <button class="btn btn-soft btn-sm" type="button" onclick="toggleCommentsBox('${escapeHtml(post.id)}')">
                  💬 استفسارات (${comments.length})
                </button>
                ${manageButtonsHtml}
              </div>
            </div>
            ${renderCommentsSection(post)}
          </div>
        `
        : "";

      return `
        <article class="mail-row">
          <div class="mail-summary" onclick="toggleMailRow('${escapeHtml(post.id)}')">
            <div class="mail-summary-main">
              <span class="badge badge-grade">الصف ${escapeHtml(post.grade)} — ${escapeHtml(post.section || "")}</span>
              <span class="badge badge-subject">${escapeHtml(post.subject || "تبليغ")}</span>
              ${post.attachment_url ? `<span class="badge badge-grade">📎</span>` : ""}
              <span class="mail-preview-text">${escapeHtml(preview)}</span>
            </div>
            <div class="mail-summary-meta">
              <span class="post-date">💬 ${comments.length}</span>
              <span class="post-date">${escapeHtml(formatDateAr(post.created_at))}</span>
              <button class="btn btn-soft btn-sm" type="button" onclick="event.stopPropagation(); toggleMailRow('${escapeHtml(post.id)}')">
                ${isExpanded ? "طي" : "فتح"}
              </button>
            </div>
          </div>
          ${expandedHtml}
        </article>
      `;
    }

    function toggleMailRow(postId) {
      state.expandedMail[postId] = !state.expandedMail[postId];
      if (!state.expandedMail[postId]) {
        state.openComments[postId] = false;
      }
      renderTeacherPosts();
    }

    function renderCommentsSection(post) {
      const comments = state.commentsByPost[post.id] || [];
      const isClosed = Boolean(post.comments_closed);
      const manageable = canManagePost(post);

      const itemsHtml = comments.length
        ? comments.map((c) => {
            const isTeacherReply = Boolean(c.is_teacher_reply);
            const authorName = escapeHtml(c.author_name || (isTeacherReply ? "مدرس" : "ولي أمر"));
            const replyTag = isTeacherReply ? `<span class="badge-teacher-reply">مدرس</span>` : "";
            const deleteBtn = manageable
              ? `<button class="btn btn-danger btn-sm" type="button" onclick="handleDeleteComment('${escapeHtml(post.id)}', '${escapeHtml(c.id)}')">حذف</button>`
              : "";

            return `
              <div class="comment-item">
                <div class="comment-top">
                  <div>
                    <span class="comment-author">${authorName}</span>
                    ${replyTag}
                    <span class="post-date">• ${escapeHtml(formatDateAr(c.created_at))}</span>
                  </div>
                  ${deleteBtn}
                </div>
                <div style="font-size: 0.84rem; color: #1e293b;">${escapeHtml(c.body)}</div>
              </div>
            `;
          }).join("")
        : `<div class="post-date" style="margin-bottom: 6px;">لا توجد تعليقات أو ردود بعد على هذا التبليغ.</div>`;

      let formHtml = "";
      if (isClosed && !manageable) {
        formHtml = `<div class="alert alert-info" style="margin-top: 6px;">التعليقات مغلقة على هذا التبليغ.</div>`;
      } else if (state.session) {
        formHtml = `
          <div class="comment-form">
            <div class="comment-form-row">
              <input id="commentAuthor-${escapeHtml(post.id)}" type="text" maxlength="60" value="${escapeHtml(state.session.name)}" placeholder="اسم المرسل" />
              <input id="commentBody-${escapeHtml(post.id)}" type="text" maxlength="${MAX_COMMENT_LENGTH}" placeholder="اكتب رداً أو توضيحاً على استفسارات أولياء الأمور..." onkeydown="if(event.key==='Enter') handleAddComment('${escapeHtml(post.id)}')" />
              <button class="btn btn-primary btn-sm" type="button" onclick="handleAddComment('${escapeHtml(post.id)}')">إرسال</button>
            </div>
            <div id="commentFeedback-${escapeHtml(post.id)}"></div>
          </div>
        `;
      } else {
        const guardianTag = formatGuardianAuthorTag(state.guardianChildren);
        formHtml = `
          <div class="comment-form">
            <div class="comment-form-row">
              <input type="text" readonly value="${escapeHtml(guardianTag)}" style="max-width: 290px; background: var(--primary-soft); color: var(--primary-dark); font-weight: 700;" />
              <input id="commentBody-${escapeHtml(post.id)}" type="text" maxlength="${MAX_COMMENT_LENGTH}" placeholder="اكتب تعليقك أو مشاركتك في النقاش (حتى 250 حرفاً)..." onkeydown="if(event.key==='Enter') handleAddComment('${escapeHtml(post.id)}')" />
              <button class="btn btn-primary btn-sm" type="button" onclick="handleAddComment('${escapeHtml(post.id)}')">إرسال التعليق</button>
            </div>
            <div id="commentFeedback-${escapeHtml(post.id)}"></div>
          </div>
        `;
      }

      return `
        <div class="comments-box">
          ${itemsHtml}
          ${formHtml}
        </div>
      `;
    }

    function toggleCommentsBox(postId) {
      state.openComments[postId] = !state.openComments[postId];
      if (state.openComments[postId]) {
        state.expandedMail[postId] = true;
      }
      if (state.mode === "parent") {
        renderParentListsOnly();
      } else {
        renderTeacherPosts();
      }
    }

    function renderGuardianSummaryBanner() {
      const headingEl = document.getElementById("guardianWelcomeHeading");
      const summaryEl = document.getElementById("guardianChildrenSummary");
      headingEl.textContent = formatGuardianGreeting(state.guardianChildren);

      summaryEl.innerHTML = state.guardianChildren
        .map((c) => `<span class="badge badge-grade">${escapeHtml(c.name)} • الصف ${escapeHtml(c.grade)} — شعبة ${escapeHtml(c.section)}</span>`)
        .join("");

      const filterChipsEl = document.getElementById("parentChildFilterChips");
      if (state.guardianChildren.length > 1) {
        filterChipsEl.classList.remove("hidden");
        const filterItems = [
          { value: "ALL", label: "الكل (جميع أبنائي)" },
          ...state.guardianChildren.map((c, idx) => ({
            value: String(idx),
            label: `${c.name} (${c.grade} — ${c.section})`
          }))
        ];
        renderChipsGroup(
          "parentChildFilterChips",
          filterItems,
          String(state.activeChildFilterIndex),
          (val) => {
            state.activeChildFilterIndex = val === "ALL" ? "ALL" : Number(val);
            state.activeSubjectFilter = "ALL";
            renderParentListsOnly();
          }
        );
      } else {
        filterChipsEl.classList.add("hidden");
        filterChipsEl.innerHTML = "";
      }
    }

    function renderParentListsOnly() {
      if (state.guardianChildren.length === 0 || state.isEditingGuardian) {
        return;
      }

      renderGuardianSummaryBanner();
      refreshPushUiStatus();

      const activePosts = filterActivePosts(state.posts);

      const targetsToMatch = state.activeChildFilterIndex === "ALL"
        ? state.guardianChildren
        : [state.guardianChildren[state.activeChildFilterIndex]].filter(Boolean);

      const allChildClassPosts = activePosts.filter((p) => {
        if (!p.grade || p.grade === "GENERAL") return false;
        const pGrade = normalizeGradeValue(p.grade);
        const pSection = normalizeSectionValue(p.section || SECTIONS[0]);
        return targetsToMatch.some((t) => t.grade === pGrade && t.section === pSection);
      });

      const subjects = Array.from(
        new Set(allChildClassPosts.map((p) => String(p.subject || "").trim()).filter(Boolean))
      );

      const subjectChipsEl = document.getElementById("parentSubjectFilterChips");
      if (subjects.length > 1) {
        subjectChipsEl.classList.remove("hidden");
        if (state.activeSubjectFilter !== "ALL" && !subjects.includes(state.activeSubjectFilter)) {
          state.activeSubjectFilter = "ALL";
        }
        const subjectItems = [
          { value: "ALL", label: `كل المواد (${allChildClassPosts.length})` },
          ...subjects.map((subj) => ({ value: subj, label: subj }))
        ];
        renderChipsGroup(
          "parentSubjectFilterChips",
          subjectItems,
          state.activeSubjectFilter,
          (val) => {
            state.activeSubjectFilter = val;
            renderParentListsOnly();
          }
        );
      } else {
        subjectChipsEl.classList.add("hidden");
        subjectChipsEl.innerHTML = "";
        state.activeSubjectFilter = "ALL";
      }

      const childrenPosts = state.activeSubjectFilter === "ALL"
        ? allChildClassPosts
        : allChildClassPosts.filter((p) => String(p.subject || "").trim() === state.activeSubjectFilter);

      const generalPosts = activePosts.filter((p) => p.grade === "GENERAL");

      const headingPostsEl = document.getElementById("parentChildrenPostsHeading");
      if (state.activeChildFilterIndex === "ALL") {
        headingPostsEl.textContent = "تبليغات صفوف أبنائي (الأسبوع الحالي)";
      } else {
        const selectedChild = state.guardianChildren[state.activeChildFilterIndex];
        headingPostsEl.textContent = selectedChild
          ? `تبليغات ${selectedChild.name} (الصف ${selectedChild.grade} — شعبة ${selectedChild.section})`
          : "تبليغات صفوف أبنائي";
      }

      document.getElementById("parentChildrenPostsCount").textContent = `${childrenPosts.length} تبليغ`;
      document.getElementById("parentGeneralCount").textContent = `${generalPosts.length} تعميم`;

      const childrenContainer = document.getElementById("parentChildrenPosts");
      childrenContainer.innerHTML = childrenPosts.length
        ? childrenPosts.map((p) => renderPostCard(p, { showManageControls: false })).join("")
        : `<div class="empty-state">لا توجد تبليغات يومية منشورة خلال آخر 7 أيام لصفوف أبنائك المحددة حالياً.</div>`;

      const generalContainer = document.getElementById("parentGeneralPosts");
      generalContainer.innerHTML = generalPosts.length
        ? generalPosts.map((p) => renderPostCard(p, { showManageControls: false })).join("")
        : `<div class="empty-state">لا توجد تعميمات عامة أو نقاشات مع الإدارة حالياً.</div>`;
    }

    function renderTeacherPosts() {
      if (!state.session) return;
      renderDailyTeacherTracker();
      const onlyMine = document.getElementById("onlyMineCheckbox").checked;
      const activePosts = filterActivePosts(state.posts);

      let classPosts = activePosts.filter((p) => p.grade !== "GENERAL");
      if (onlyMine) {
        classPosts = classPosts.filter((p) => p.teacher_id === state.session.id);
      }

      const generalPosts = activePosts.filter((p) => p.grade === "GENERAL");

      const classContainer = document.getElementById("teacherClassPostsList");
      classContainer.innerHTML = classPosts.length
        ? classPosts.map((p) => renderMailRowCard(p)).join("")
        : `<div class="empty-state">لا توجد تبليغات صفوف نشطة لعرضها.</div>`;

      document.getElementById("teacherGeneralCountBadge").textContent = `${generalPosts.length} تعميم`;
      const generalContainer = document.getElementById("teacherGeneralPostsList");
      generalContainer.innerHTML = generalPosts.length
        ? generalPosts.map((p) => renderPostCard(p, { showManageControls: true })).join("")
        : `<div class="empty-state">لا توجد تعميمات عامة أو تبليغات إدارية منشورة حالياً.</div>`;
    }

    function handlePostAttachmentChange(inputEl) {
      const file = inputEl && inputEl.files && inputEl.files[0];
      if (!file) return;

      const isImage = file.type.startsWith("image/");
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);

      if (!isImage && !isPdf) {
        alert("يرجى اختيار صورة أو ملف PDF فقط.");
        inputEl.value = "";
        return;
      }

      if (file.size > MAX_ATTACHMENT_BYTES) {
        alert("حجم الملف يتجاوز 8 MB. يرجى اختيار ملف أصغر.");
        inputEl.value = "";
        return;
      }

      state.pendingAttachment = file;
      const sizeKb = Math.max(1, Math.round(file.size / 1024));
      document.getElementById("postAttachmentPreview").textContent = `📎 ${file.name} (${sizeKb} KB)`;
      document.getElementById("clearAttachmentBtn").classList.remove("hidden");
    }

    function clearPostAttachment() {
      state.pendingAttachment = null;
      const cam = document.getElementById("postCameraInput");
      const fil = document.getElementById("postFileInput");
      const prev = document.getElementById("postAttachmentPreview");
      const clr = document.getElementById("clearAttachmentBtn");
      if (cam) cam.value = "";
      if (fil) fil.value = "";
      if (prev) prev.textContent = "";
      if (clr) clr.classList.add("hidden");
    }

    async function uploadAttachmentToStorage(file) {
      const extMatch = (file.name || "").match(/\.[a-zA-Z0-9]+$/);
      const ext = extMatch ? extMatch[0].toLowerCase() : (file.type === "application/pdf" ? ".pdf" : ".jpg");
      const safeUser = encodeURIComponent(state.session ? state.session.id : "user");
      const fileName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
      const objectPath = `${SCHOOL_SLUG}/${safeUser}/${fileName}`;

      const res = await fetch(
        `${SUPABASE_URL}/storage/v1/object/${encodeURIComponent(ATTACHMENT_BUCKET)}/${objectPath}`,
        {
          method: "POST",
          headers: {
            "apikey": SUPABASE_ANON_KEY,
            "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
            "Content-Type": file.type || "application/octet-stream",
            "x-upsert": "false"
          },
          body: file
        }
      );

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`تعذر رفع المرفق: ${errText}`);
      }

      const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${ATTACHMENT_BUCKET}/${objectPath}`;
      const isPdf = file.type === "application/pdf" || ext === ".pdf";
      return {
        url: publicUrl,
        type: isPdf ? "pdf" : "image"
      };
    }

    async function handlePublishPost() {
      if (!state.session) return;
      resetIdleTimer();

      const fb = document.getElementById("publishFeedback");
      const btn = document.getElementById("publishPostBtn");
      const rawSubject = document.getElementById("postSubjectInput").value.trim();
      const body = document.getElementById("postBodyInput").value.trim();
      const grade = state.postGrade;
      const section = grade === "GENERAL" ? "" : state.postSection;

      if (!body && !state.pendingAttachment) {
        fb.innerHTML = `<span class="alert alert-danger" style="display:inline-block;margin:0;padding:4px 9px;">يرجى كتابة نص التبليغ أو إرفاق ملف.</span>`;
        return;
      }

      const defaultSubj = grade === "GENERAL"
        ? (state.session.isSchoolAdmin ? "تعميم إداري" : "تعميم عام")
        : (state.session.isSchoolAdmin ? "تبليغ إداري" : (state.session.subject && state.session.subject !== "مادة دراسية" ? state.session.subject : "واجب يومي"));
      const subject = rawSubject || defaultSubj;
      const finalBody = body || (state.pendingAttachment ? "مرفق تعليمي / صورة سبورة" : "");

      btn.disabled = true;
      fb.innerHTML = "";

      try {
        let attachmentInfo = null;
        if (state.pendingAttachment) {
          attachmentInfo = await uploadAttachmentToStorage(state.pendingAttachment);
        }

        await sbRpc("school_publish", {
          p_token: state.token,
          p_grade: grade,
          p_section: section,
          p_subject: subject,
          p_body: finalBody,
          p_attachment_url: attachmentInfo ? attachmentInfo.url : null,
          p_attachment_type: attachmentInfo ? attachmentInfo.type : null
        });

                document.getElementById("postBodyInput").value = "";
        clearPostAttachment();
        fb.innerHTML = `<span class="alert alert-success" style="display:inline-block;margin:0;padding:4px 9px;">تم نشر التبليغ بنجاح.</span>`;

        fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "apikey": SUPABASE_ANON_KEY,
            "Authorization": `Bearer ${SUPABASE_ANON_KEY}`
          },
          body: JSON.stringify({
            title: grade === "GENERAL"
              ? `تعميم: ${subject}`
              : `تبليغ الصف ${grade} (${section}) - ${subject}`,
            body: finalBody.slice(0, 160),
            url: "./",
            school: SCHOOL_SLUG,
            grade,
            section
          })
        }).catch(() => {});

        await refreshAllData(false);
      } catch (err) {
        fb.innerHTML = `<span class="alert alert-danger" style="display:inline-block;margin:0;padding:4px 9px;">خطأ أثناء النشر: ${escapeHtml(err.message)}</span>`;
      } finally {
        btn.disabled = false;
      }
    }

    async function handleDeletePost(postId) {
      if (!state.session) return;
      resetIdleTimer();
      const post = state.posts.find((p) => p.id === postId);
      if (!canManagePost(post)) return;
      if (!confirm("هل أنت متأكد من حذف هذا التبليغ؟")) return;

      try {
        await sbRpc("school_delete_announcement", { p_token: state.token, p_id: postId });
        await refreshAllData(false);
      } catch (err) {
        alert(`تعذر حذف التبليغ: ${err.message}`);
      }
    }

    async function handleToggleComments(postId, closedState) {
      if (!state.session) return;
      resetIdleTimer();
      const post = state.posts.find((p) => p.id === postId);
      if (!canManagePost(post)) return;

      try {
        await sbRpc("school_toggle_comments", {
          p_token: state.token,
          p_id: postId,
          p_closed: Boolean(closedState)
        });
        await refreshAllData(false);
      } catch (err) {
        alert(`تعذر تحديث حالة التعليقات: ${err.message}`);
      }
    }

    async function handleAddComment(postId) {
      if (state.session) resetIdleTimer();

      const bodyEl = document.getElementById(`commentBody-${postId}`);
      const fbEl = document.getElementById(`commentFeedback-${postId}`);
      const rawBody = (bodyEl ? bodyEl.value : "").trim();

      if (!rawBody) {
        fbEl.innerHTML = `<div class="alert alert-danger" style="margin-top:6px;">يرجى كتابة نص التعليق قبل الإرسال.</div>`;
        return;
      }

      if (rawBody.length > MAX_COMMENT_LENGTH) {
        fbEl.innerHTML = `<div class="alert alert-danger" style="margin-top:6px;">الحد الأقصى للتعليق هو ${MAX_COMMENT_LENGTH} حرفاً.</div>`;
        return;
      }

      const isTeacherReply = Boolean(state.session);
      let authorName = "";

      if (isTeacherReply) {
        const authorEl = document.getElementById(`commentAuthor-${postId}`);
        authorName = (authorEl ? authorEl.value : "").trim() || state.session.name;
      } else {
        if (state.guardianChildren.length === 0) {
          state.isEditingGuardian = true;
          renderGuardianSetupCard();
          return;
        }
        authorName = formatGuardianAuthorTag(state.guardianChildren);
      }

      try {
        if (isTeacherReply) {
          await sbRpc("school_teacher_comment", {
            p_token: state.token,
            p_announcement_id: postId,
            p_author_name: authorName,
            p_body: rawBody
          });
        } else {
          await sbRpc("school_add_parent_comment", {
            p_slug: SCHOOL_SLUG,
            p_announcement_id: postId,
            p_author_name: authorName,
            p_body: rawBody
          });
        }

        state.openComments[postId] = true;
        state.expandedMail[postId] = true;
        await refreshAllData(false);
      } catch (err) {
        fbEl.innerHTML = `<div class="alert alert-danger" style="margin-top:6px;">تعذر إرسال التعليق: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function handleDeleteComment(postId, commentId) {
      if (!state.session) return;
      resetIdleTimer();
      const post = state.posts.find((p) => p.id === postId);
      if (!canManagePost(post)) return;

      try {
        await sbRpc("school_delete_comment", { p_token: state.token, p_comment_id: commentId });
        state.openComments[postId] = true;
        state.expandedMail[postId] = true;
        await refreshAllData(false);
      } catch (err) {
        alert(`تعذر حذف التعليق: ${err.message}`);
      }
    }

    async function loadAdminTeachersTable() {
      if (!state.session || !state.session.isSystemAdmin) return;
      try {
        const list = await sbRpc("school_admin_list_teachers", { p_token: state.token });
        if (Array.isArray(list)) {
          state.teacherAccounts = list.map((row) => ({
            id: row.id,
            teacher_name: row.teacher_name,
            subject: row.subject || "",
            pin: row.pin || "",
            is_system_admin: Boolean(row.is_system_admin),
            is_admin: Boolean(row.is_admin),
            active: row.active !== false
          }));
        }
      } catch (_) {}

      renderDailyTeacherTracker();

      const sel = document.getElementById("adminTeacherSelect");
      const tbody = document.getElementById("adminTeachersTableBody");
      sel.innerHTML = "";
      tbody.innerHTML = "";

      state.teacherAccounts.forEach((acc) => {
        const opt = document.createElement("option");
        opt.value = acc.id;
        opt.textContent = `${acc.id} — ${acc.teacher_name} (${formatTeacherRoleTitle(acc)})`;
        sel.appendChild(opt);

        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td>${escapeHtml(acc.id)}</td>
          <td>${escapeHtml(acc.teacher_name)}</td>
          <td>${escapeHtml(formatTeacherRoleTitle(acc))}</td>
          <td>${escapeHtml(acc.pin || "")}</td>
          <td>${acc.active === false ? "موقوف" : "نشط"}</td>
          <td>
            <button class="btn btn-soft btn-sm" type="button" onclick="selectAdminTeacher('${escapeHtml(acc.id)}')">تعديل</button>
          </td>
        `;
        tbody.appendChild(tr);
      });

      fillAdminTeacherForm();
    }

    function selectAdminTeacher(id) {
      document.getElementById("adminTeacherSelect").value = id;
      fillAdminTeacherForm();
    }

    function fillAdminTeacherForm() {
      const id = document.getElementById("adminTeacherSelect").value;
      const acc = state.teacherAccounts.find((t) => t.id === id);
      if (!acc) return;
      document.getElementById("adminTeacherNameInput").value = acc.teacher_name || "";
      document.getElementById("adminTeacherSubjectInput").value = acc.subject || "";
      document.getElementById("adminTeacherPinInput").value = acc.pin || "";
      document.getElementById("adminTeacherActiveSelect").value = acc.active === false ? "false" : "true";
    }

    async function handleAdminSaveTeacher() {
      if (!state.session || !state.session.isSystemAdmin) return;
      resetIdleTimer();

      const id = document.getElementById("adminTeacherSelect").value;
      const name = document.getElementById("adminTeacherNameInput").value.trim();
      const subject = document.getElementById("adminTeacherSubjectInput").value.trim();
      const pin = document.getElementById("adminTeacherPinInput").value.trim();
      const active = document.getElementById("adminTeacherActiveSelect").value === "true";
      const fb = document.getElementById("adminFeedback");

      if (!name || !pin) {
        fb.innerHTML = `<div class="alert alert-danger">يرجى إدخال اسم المدرس والرمز السري.</div>`;
        return;
      }

      try {
        await sbRpc("school_admin_upsert_teacher", {
          p_token: state.token,
          p_id: id,
          p_teacher_name: name,
          p_subject: subject,
          p_pin: pin,
          p_active: active
        });
        fb.innerHTML = `<div class="alert alert-success">تم حفظ بيانات الحساب (${escapeHtml(id)}) بنجاح.</div>`;
        await loadAdminTeachersTable();
      } catch (err) {
        fb.innerHTML = `<div class="alert alert-danger">تعذر حفظ بيانات الحساب: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function refreshAllData(runCleanup = false) {
      if (runCleanup) {
        cleanupExpiredDailyPosts();
      }
      await fetchPostsAndComments();
      if (state.mode === "parent") {
        renderParentListsOnly();
      } else if (state.session) {
        renderDailyTeacherTracker();
        renderTeacherPosts();
      }
    }

    ["click", "keydown", "scroll", "touchstart"].forEach((evtName) => {
      window.addEventListener(evtName, () => {
        if (state.session && state.mode === "teacher") {
          resetIdleTimer();
        }
      }, { passive: true });
    });

    (async function init() {
      state.guardianChildren = loadSavedGuardianProfile();
      renderGuardianSetupCard();
      renderTeacherPostControls();

      try {
        const saved = sessionStorage.getItem(TOKEN_KEY);
        if (saved) {
          const s = await sbRpc("school_session", { p_token: saved });
          if (s && s.teacher) {
            state.token = saved;
            startSession({
              id: s.teacher.id,
              teacher_name: s.teacher.name,
              subject: s.teacher.subject,
              is_system_admin: s.teacher.is_system_admin,
              is_admin: s.teacher.is_admin,
              active: true
            });
          } else {
            sessionStorage.removeItem(TOKEN_KEY);
          }
        }
      } catch (_) {}

      await fetchPostsAndComments();
      await loadAccountsMetadata();
      renderTeacherPostControls();

      if (state.session) {
        renderDailyTeacherTracker();
        renderTeacherPosts();
        if (state.session.isSystemAdmin) loadAdminTeachersTable();
      } else {
        renderParentListsOnly();
      }
      refreshPushUiStatus();
      cleanupExpiredDailyPosts();
    })();

    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js").then(() => {
          refreshPushUiStatus();
        }).catch(() => {});
      });
    }
