    // =========================================================================
    // الربط السحابي عبر Firebase Firestore وعزل الأجهزة (Device ID Isolation)
    // =========================================================================
    const firebaseConfig = {
        apiKey: "AIzaSyA6kt-gmzaP48O9UrMgftscepK9tIzpG9Q",
        authDomain: "my-gemini-site-2026.firebaseapp.com",
        projectId: "my-gemini-site-2026",
        storageBucket: "my-gemini-site-2026.firebasestorage.app",
        messagingSenderId: "481544142251",
        appId: "1:481544142251:web:5d53ec7cd5a4d17b4b26ee"
    };

    let firestoreDb = null;
    let currentDeviceId = null;
    let unsubscribeFirestoreSnapshot = null;
    let isApplyingCloudSnapshot = false;
    let lastLocalWriteTs = 0;
    const DEFAULT_TRIAL_MS = 14 * 24 * 60 * 60 * 1000;
    const DEFAULT_SUPERVISOR_REMINDER_MSG = "انتهت الفترة التجريبية أو الاشتراك. يرجى التواصل مع الإدارة لتجديد الاشتراك وتفعيل النسخة.";
    let deviceTrialEndsAt = Date.now() + DEFAULT_TRIAL_MS;
    let deviceIsLicensed = false;
    let deviceSubscriptionLifetime = false;
    let cachedReminderMessage = DEFAULT_SUPERVISOR_REMINDER_MSG;
    let cachedAdminWhatsapp = "";

    function loadCachedLicenseState() {
        try {
            const rawEnds = localStorage.getItem("cashmate_trial_ends_at_v1");
            if (rawEnds !== null && rawEnds !== "") {
                const parsed = parseInt(rawEnds, 10);
                if (!isNaN(parsed) && parsed > 0) deviceTrialEndsAt = parsed;
            } else {
                localStorage.setItem("cashmate_trial_ends_at_v1", String(deviceTrialEndsAt));
            }
            const rawLic = localStorage.getItem("cashmate_is_licensed_v1");
            if (rawLic !== null) {
                deviceIsLicensed = (rawLic === "1" || rawLic === "true");
            }
            deviceSubscriptionLifetime = deviceIsLicensed && localStorage.getItem("cashmate_subscription_lifetime_v1") !== "0";
            const rawMsg = localStorage.getItem("cashmate_supervisor_reminder_msg_v1");
            if (rawMsg && rawMsg.trim()) {
                cachedReminderMessage = rawMsg.trim();
            }
            const rawWa = localStorage.getItem("cashmate_supervisor_whatsapp_v1");
            if (rawWa && rawWa.trim()) {
                cachedAdminWhatsapp = rawWa.trim();
            }
        } catch(e) {}
    }

    function saveCachedLicenseState(trialEndsAt, licensed, lifetime = licensed) {
        deviceTrialEndsAt = (typeof trialEndsAt === "number" && !isNaN(trialEndsAt) && trialEndsAt > 0)
            ? trialEndsAt
            : (Date.now() + DEFAULT_TRIAL_MS);
        deviceIsLicensed = Boolean(licensed);
        deviceSubscriptionLifetime = deviceIsLicensed && Boolean(lifetime);
        try {
            localStorage.setItem("cashmate_trial_ends_at_v1", String(deviceTrialEndsAt));
            localStorage.setItem("cashmate_is_licensed_v1", deviceIsLicensed ? "1" : "0");
            localStorage.setItem("cashmate_subscription_lifetime_v1", deviceSubscriptionLifetime ? "1" : "0");
        } catch(e) {}
    }

    function getDeviceTrialEndsAt() {
        return deviceTrialEndsAt;
    }

    function getDeviceIsLicensed() {
        return deviceIsLicensed;
    }

    function getDeviceSubscriptionLifetime() {
        return deviceSubscriptionLifetime;
    }

    function isDeviceTrialExpired() {
        return !deviceSubscriptionLifetime && Date.now() >= deviceTrialEndsAt;
    }

    function getSupervisorReminderMessage() {
        return cachedReminderMessage || DEFAULT_SUPERVISOR_REMINDER_MSG;
    }

    function getSupervisorAdminWhatsapp() {
        return cachedAdminWhatsapp || "";
    }

    loadCachedLicenseState();

    function getOriginalDeviceId() {
        let orig = "";
        try { orig = (localStorage.getItem("cashmate_original_device_id") || "").trim(); } catch(e) {}
        return orig;
    }

    function updateReturnToOriginalDeviceButton() {
        const origId = getOriginalDeviceId();
        const activeId = currentDeviceId || "";
        const isLinkedToOther = Boolean(origId && activeId && activeId !== origId);

        const btn = document.getElementById("returnOriginalDeviceBtn");
        if (btn) {
            if (isLinkedToOther) {
                btn.innerText = `العودة لجهازي الأصلي (${origId})`;
                btn.style.display = "inline-flex";
            } else {
                btn.style.display = "none";
            }
        }

        const lockBtn = document.getElementById("lockScreenReturnOriginalBtn");
        if (lockBtn) {
            lockBtn.style.display = isLinkedToOther ? "inline-flex" : "none";
        }
    }

    function getOrCreateDeviceId() {
        let id = "";
        try { id = (localStorage.getItem("cashmate_device_id") || "").trim(); } catch(e) {}
        if (!id) {
            const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
            let code = "";
            for (let i = 0; i < 6; i++) {
                code += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            id = "DEV-" + code;
            try { localStorage.setItem("cashmate_device_id", id); } catch(e) {}
        }
        if (!getOriginalDeviceId()) {
            try { localStorage.setItem("cashmate_original_device_id", id); } catch(e) {}
        }
        currentDeviceId = id;
        const disp = document.getElementById("settingsCurrentDeviceId");
        if (disp) disp.innerText = id;
        updateReturnToOriginalDeviceButton();
        return id;
    }

    function updateCloudSyncBadge(isOnline, customLabel = null) {
        const badge = document.getElementById("cloudSyncStatusBadge");
        if (!badge) return;
        if (isOnline && navigator.onLine !== false) {
            badge.className = "cloud-sync-status-pill is-online";
            badge.innerText = customLabel || "متصل بالسحابة";
        } else {
            badge.className = "cloud-sync-status-pill is-local";
            badge.innerText = customLabel || "حفظ محلي";
        }
    }

    function buildCloudPayload() {
        return {
            deviceId: currentDeviceId,
            transactions: allTransactions,
            clientTransactions: clientTransactions,
            wallets: paymentWallets,
            expenseCategories: savedExpenseCategories,
            incomeCategories: savedIncomeCategories,
            clients: savedClients,
            archivedClients: archivedClients,
            appLockPassword: appLockPassword || "",
            deletePassword: deletePassword || "",
            updatedAt: Date.now()
        };
    }

    function applyCloudDeviceSettings(data) {
        if (typeof data.appTitle === "string" && data.appTitle !== customAppTitle) {
            customAppTitle = data.appTitle;
            UnifiedStorage.save("app_custom_title_v1", customAppTitle);
            updateAppTitleDisplay();
        }

        const nextEndsAt = Number.isFinite(data.trialEndsAt) && data.trialEndsAt > 0
            ? data.trialEndsAt
            : deviceTrialEndsAt;
        const nextLicensed = typeof data.isLicensed === "boolean" ? data.isLicensed : deviceIsLicensed;
        const nextLifetime = nextLicensed && (typeof data.isLicensed === "boolean" || typeof data.subscriptionLifetime === "boolean"
            ? data.subscriptionLifetime !== false
            : deviceSubscriptionLifetime);
        const trialWasExpired = isDeviceTrialExpired();
        if (nextEndsAt !== deviceTrialEndsAt || nextLicensed !== deviceIsLicensed || nextLifetime !== deviceSubscriptionLifetime) {
            saveCachedLicenseState(nextEndsAt, nextLicensed, nextLifetime);
        }
        if (typeof renderTrialQuotaStatusBadge === "function") renderTrialQuotaStatusBadge();
        const licModal = document.getElementById("licenseRequiredModal");
        if (trialWasExpired && !isDeviceTrialExpired() && licModal && licModal.classList.contains("is-active-modal")) {
            if (typeof attemptCloseLicenseReminderModal === "function") attemptCloseLicenseReminderModal();
            if (typeof displayToast === "function") displayToast("تم تفعيل الاشتراك وتمديد الصلاحية بنجاح");
        }
    }

    function applyCloudPayload(data) {
        if (!data || typeof data !== "object") return;
        isApplyingCloudSnapshot = true;
        try {
            if (Array.isArray(data.transactions)) allTransactions = data.transactions;
            if (Array.isArray(data.clientTransactions)) clientTransactions = data.clientTransactions;
            if (Array.isArray(data.wallets) && data.wallets.length > 0) paymentWallets = normalizeWalletList(data.wallets);
            if (Array.isArray(data.expenseCategories)) savedExpenseCategories = data.expenseCategories;
            if (Array.isArray(data.incomeCategories)) savedIncomeCategories = data.incomeCategories;
            if (Array.isArray(data.clients)) savedClients = data.clients;
            if (Array.isArray(data.archivedClients)) archivedClients = data.archivedClients;
            if (data.appLockPassword !== undefined) appLockPassword = data.appLockPassword || "";
            if (data.deletePassword !== undefined) deletePassword = data.deletePassword || "";
            applyCloudDeviceSettings(data);

            migrateClientTransactionsIfNeeded();
            persistAllDataOnly();
            renderDynamicWalletsUI();
            renderCategoriesDatalistAndChips();
            updateClientsDatalist();
            renderMainState();
            const stmtView = document.getElementById("clientStatementView");
            if (stmtView && !stmtView.classList.contains("is-hidden")) {
                renderClientStatement();
            }
        } finally {
            isApplyingCloudSnapshot = false;
        }
    }

    function pushCloudSync(isInitialCreate = false, includeAppTitle = isInitialCreate) {
        if (!firestoreDb || !currentDeviceId || isApplyingCloudSnapshot) return;
        try {
            lastLocalWriteTs = Date.now();
            const payload = buildCloudPayload();
            payload.updatedAt = lastLocalWriteTs;
            if (includeAppTitle) payload.appTitle = customAppTitle || "";
            if (isInitialCreate) {
                payload.trialEndsAt = deviceTrialEndsAt;
                payload.isLicensed = false;
                payload.subscriptionLifetime = false;
            }
            firestoreDb.collection("cashmate_devices").doc(currentDeviceId)
                .set(payload, { merge: true })
                .then(() => {
                    updateCloudSyncBadge(true, "متصل ومزامن");
                })
                .catch(() => {
                    updateCloudSyncBadge(false, "حفظ محلي");
                });
        } catch(e) {
            updateCloudSyncBadge(false, "حفظ محلي");
        }
    }

    function attachDeviceRealtimeListener(deviceId) {
        if (!firestoreDb || !deviceId) return;
        if (typeof unsubscribeFirestoreSnapshot === "function") {
            try { unsubscribeFirestoreSnapshot(); } catch(e) {}
            unsubscribeFirestoreSnapshot = null;
        }
        const docRef = firestoreDb.collection("cashmate_devices").doc(deviceId);
        unsubscribeFirestoreSnapshot = docRef.onSnapshot((docSnap) => {
            if (!docSnap.exists) return;
            updateCloudSyncBadge(true, "متصل بالسحابة");
            if (docSnap.metadata && docSnap.metadata.hasPendingWrites) return;
            const data = docSnap.data();
            if (!data) return;
            if (data.updatedAt && data.updatedAt <= lastLocalWriteTs) {
                // Supervisor edits leave the transaction sync timestamp intact.
                if (!docSnap.metadata?.fromCache) applyCloudDeviceSettings(data);
                return;
            }
            applyCloudPayload(data);
        }, () => {
            updateCloudSyncBadge(false, "حفظ محلي");
        });
    }
    function initCloudSync() {
        const devId = getOrCreateDeviceId();
        if (typeof firebase === "undefined" || !firebase.initializeApp || !firebase.firestore) {
            updateCloudSyncBadge(false, "حفظ محلي");
            return;
        }
        try {
            if (!firebase.apps.length) {
                firebase.initializeApp(firebaseConfig);
            }
            firestoreDb = firebase.firestore();
            firestoreDb.enablePersistence({ synchronizeTabs: true }).catch(() => {});

            window.addEventListener("online", () => updateCloudSyncBadge(true, "متصل بالسحابة"));
            window.addEventListener("offline", () => updateCloudSyncBadge(false, "حفظ محلي"));

            const docRef = firestoreDb.collection("cashmate_devices").doc(devId);
            docRef.get().then((docSnap) => {
                if (!docSnap.exists) {
                    saveCachedLicenseState(Date.now() + DEFAULT_TRIAL_MS, false);
                    pushCloudSync(true);
                } else {
                    const data = docSnap.data();
                    if (data) {
                        const cloudEmpty = (!Array.isArray(data.transactions) || data.transactions.length === 0) &&
                                           (!Array.isArray(data.clientTransactions) || data.clientTransactions.length === 0);
                        const hasLocalData = allTransactions.length > 0 || clientTransactions.length > 0;
                        if (cloudEmpty && hasLocalData) {
                            applyCloudDeviceSettings(data);
                            pushCloudSync(false, typeof data.appTitle !== "string");
                        } else {
                            applyCloudPayload(data);
                        }
                    }
                    updateCloudSyncBadge(true, "متصل بالسحابة");
                }
                attachDeviceRealtimeListener(devId);
                fetchSupervisorConfigFromCloud();
            }).catch(() => {
                updateCloudSyncBadge(false, "حفظ محلي");
                attachDeviceRealtimeListener(devId);
            });
        } catch(e) {
            updateCloudSyncBadge(false, "حفظ محلي");
        }
    }

    function copyDeviceIdToClipboard() {
        const code = currentDeviceId || getOrCreateDeviceId();
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(code).then(() => {
                displayToast("تم نسخ كود الجهاز: " + code);
            }).catch(() => {
                displayToast("كود الجهاز: " + code);
            });
        } else {
            displayToast("كود الجهاز: " + code);
        }
    }

    function applyActiveDeviceSwitch(targetId, data) {
        currentDeviceId = targetId;
        try { localStorage.setItem("cashmate_device_id", targetId); } catch(e) {}
        const disp = document.getElementById("settingsCurrentDeviceId");
        if (disp) disp.innerText = targetId;
        updateReturnToOriginalDeviceButton();
        const endsAt = (data && typeof data.trialEndsAt === "number" && !isNaN(data.trialEndsAt) && data.trialEndsAt > 0)
            ? data.trialEndsAt
            : (Date.now() + DEFAULT_TRIAL_MS);
        const lic = (data && typeof data.isLicensed === "boolean") ? data.isLicensed : false;
        saveCachedLicenseState(endsAt, lic, lic && data.subscriptionLifetime !== false);
        if (data) applyCloudPayload(data);
        attachDeviceRealtimeListener(targetId);
        updateCloudSyncBadge(true, "متصل ومزامن");
    }

    function verifySecurityPasswordThenRun(title, msg, confirmLabel, actionFn) {
        const activePwd = (typeof deletePassword === "string" && deletePassword)
            ? deletePassword
            : ((typeof appLockPassword === "string" && appLockPassword) ? appLockPassword : "");
        if (activePwd && typeof promptConfirmDialog === "function") {
            promptConfirmDialog(title, msg, actionFn, true, confirmLabel, activePwd);
        } else {
            actionFn();
        }
    }

    function linkAndRestoreDeviceId() {
        const inp = document.getElementById("linkOtherDeviceIdInput");
        const newId = (inp ? inp.value : "").trim().toUpperCase();
        if (!newId) {
            displayToast("يرجى إدخال كود الجهاز المطلوب ربطه", true);
            return;
        }
        if (!firestoreDb) {
            displayToast("تعذر الاتصال بقاعدة البيانات السحابية حالياً", true);
            return;
        }
        const performLink = () => {
            if (!getOriginalDeviceId() && currentDeviceId) {
                try { localStorage.setItem("cashmate_original_device_id", currentDeviceId); } catch(e) {}
            }
            firestoreDb.collection("cashmate_devices").doc(newId).get().then((docSnap) => {
                if (!docSnap.exists) {
                    displayToast("لم يتم العثور على بيانات لهذا الكود: " + newId, true);
                    return;
                }
                const data = docSnap.data();
                if (inp) inp.value = "";
                applyActiveDeviceSwitch(newId, data);
                displayToast("تم ربط الجهاز واستعادة البيانات بنجاح");
            }).catch(() => {
                displayToast("حدث خطأ أثناء الاتصال بالسحابة، تحقق من الإنترنت", true);
            });
        };
        verifySecurityPasswordThenRun(
            "تأكيد ربط الجهاز",
            `هل تريد ربط الجهاز بالكود ${newId} واستعادة بياناته؟`,
            "تأكيد الربط",
            performLink
        );
    }

    function switchBackToOriginalDeviceCore(origId, onDone) {
        if (!firestoreDb) {
            currentDeviceId = origId;
            try { localStorage.setItem("cashmate_device_id", origId); } catch(e) {}
            const disp = document.getElementById("settingsCurrentDeviceId");
            if (disp) disp.innerText = origId;
            updateReturnToOriginalDeviceButton();
            if (typeof onDone === "function") onDone(null);
            return;
        }
        firestoreDb.collection("cashmate_devices").doc(origId).get().then((docSnap) => {
            const data = docSnap.exists ? docSnap.data() : null;
            applyActiveDeviceSwitch(origId, data);
            if (typeof onDone === "function") onDone(data);
        }).catch(() => {
            applyActiveDeviceSwitch(origId, null);
            updateCloudSyncBadge(false, "حفظ محلي");
            if (typeof onDone === "function") onDone(null);
        });
    }

    function returnToOriginalDeviceId() {
        const origId = getOriginalDeviceId();
        if (!origId || origId === currentDeviceId) {
            updateReturnToOriginalDeviceButton();
            return;
        }
        const performReturn = () => {
            switchBackToOriginalDeviceCore(origId, () => {
                displayToast("تمت العودة إلى جهازك الأصلي بنجاح");
            });
        };
        verifySecurityPasswordThenRun(
            "تأكيد العودة للجهاز الأصلي",
            `هل تريد العودة إلى جهازك الأصلي (${origId})؟`,
            "تأكيد العودة",
            performReturn
        );
    }

    function returnToOriginalFromLockScreen() {
        const origId = getOriginalDeviceId();
        if (!origId || origId === currentDeviceId) {
            updateReturnToOriginalDeviceButton();
            return;
        }
        promptConfirmDialog(
            "تأكيد العودة للجهاز الأصلي",
            `هل تريد العودة إلى جهازك الأصلي (${origId})؟`,
            () => {
                if (getOriginalDeviceId() !== origId || currentDeviceId === origId) return;
                switchBackToOriginalDeviceCore(origId, (data) => {
                    if (!data || data.appLockPassword === undefined) {
                        appLockPassword = "";
                        if (typeof persistAllDataOnly === "function") persistAllDataOnly();
                    }
                    if (typeof renderSecuritySettingsUI === "function") renderSecuritySettingsUI();
                    if (typeof checkAppLockOnStartup === "function") checkAppLockOnStartup();
                    displayToast("تمت العودة إلى جهازك الأصلي بنجاح");
                });
            },
            false,
            "تأكيد العودة",
            null,
            { destructive: false }
        );
    }

    // =========================================================================
    // لوحة المشرف العام (Supervisor Licensing & Remote Control)
    // =========================================================================
    const SUPERVISOR_MASTER_HASH = "adebb30dfbe85d422945c5556e2c5e519637cd9e3271caa371df007ac618a4a2";
    const SUPERVISOR_MASTER_CACHE_KEY = "cashmate_supervisor_master_hash_v1";

    function sha256FallbackHex(ascii) {
        const rightRotate = (val, amt) => (val >>> amt) | (val << (32 - amt));
        const mathPow = Math.pow;
        const maxWord = mathPow(2, 32);
        let result = "";
        const words = [];
        const asciiBitLength = ascii.length * 8;
        const hash = [];
        const k = [];
        let primeCounter = 0;
        const isComposite = {};
        for (let candidate = 2; primeCounter < 64; candidate++) {
            if (!isComposite[candidate]) {
                for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
                hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
                k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
            }
        }
        ascii += "\x80";
        while (ascii.length % 64 - 56) ascii += "\x00";
        for (let i = 0; i < ascii.length; i++) {
            const j = ascii.charCodeAt(i);
            words[i >> 2] |= j << ((3 - i) % 4) * 8;
        }
        words[words.length] = (asciiBitLength / maxWord) | 0;
        words[words.length] = asciiBitLength;
        for (let j = 0; j < words.length;) {
            const w = words.slice(j, j += 16);
            const oldHash = hash.slice(0);
            for (let i = 0; i < 64; i++) {
                const w15 = w[i - 15], w2 = w[i - 2];
                const a = hash[0], e = hash[4];
                const temp1 = hash[7]
                    + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
                    + ((e & hash[5]) ^ ((~e) & hash[6]))
                    + k[i]
                    + (w[i] = (i < 16) ? w[i] : (
                        w[i - 16]
                        + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
                        + w[i - 7]
                        + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
                    ) | 0);
                const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
                    + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
                hash.unshift((temp1 + temp2) | 0);
                hash[4] = (hash[4] + temp1) | 0;
                hash.pop();
            }
            for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
        }
        for (let i = 0; i < 8; i++) {
            for (let j = 3; j + 1; j--) {
                const b = (hash[i] >> (j * 8)) & 255;
                result += ((b < 16) ? 0 : "") + b.toString(16);
            }
        }
        return result;
    }

    async function hashSupervisorPassword(inputPwd) {
        const raw = String(inputPwd || "");
        if (!raw) return "";
        try {
            if (window.crypto && window.crypto.subtle && typeof TextEncoder !== "undefined") {
                const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
                return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
            }
        } catch(e) {}
        const utf8 = unescape(encodeURIComponent(raw));
        return sha256FallbackHex(utf8);
    }

    async function getEffectiveSupervisorMasterHash() {
        let cached = "";
        try { cached = (localStorage.getItem(SUPERVISOR_MASTER_CACHE_KEY) || "").trim(); } catch(e) {}
        if (firestoreDb) {
            try {
                const docSnap = await firestoreDb.collection("cashmate_settings").doc("supervisor_config").get();
                if (docSnap.exists) {
                    const data = docSnap.data() || {};
                    if (typeof data.masterHash === "string" && data.masterHash.trim()) {
                        const cloudHash = data.masterHash.trim();
                        try { localStorage.setItem(SUPERVISOR_MASTER_CACHE_KEY, cloudHash); } catch(e) {}
                        return cloudHash;
                    }
                }
            } catch(e) {}
        }
        return cached || SUPERVISOR_MASTER_HASH;
    }

    async function verifySupervisorPassword(inputPwd) {
        const enteredHash = await hashSupervisorPassword(inputPwd);
        if (!enteredHash) return false;
        const targetHash = await getEffectiveSupervisorMasterHash();
        return enteredHash === targetHash;
    }

    async function changeSupervisorMasterPassword(currentPwd, newPwd) {
        const isCurrentOk = await verifySupervisorPassword(currentPwd);
        if (!isCurrentOk) {
            return { ok: false, error: "كلمة المرور الحالية غير صحيحة!" };
        }
        const trimmedNew = String(newPwd || "");
        if (trimmedNew.length < 6) {
            return { ok: false, error: "كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل" };
        }
        const newHash = await hashSupervisorPassword(trimmedNew);
        if (firestoreDb) {
            await firestoreDb.collection("cashmate_settings").doc("supervisor_config").set({
                masterHash: newHash,
                updatedAt: Date.now()
            }, { merge: true });
        }
        try { localStorage.setItem(SUPERVISOR_MASTER_CACHE_KEY, newHash); } catch(e) {}
        return { ok: true };
    }

    async function fetchSupervisorConfigFromCloud() {
        if (!firestoreDb) return;
        try {
            const docSnap = await firestoreDb.collection("cashmate_settings").doc("supervisor_config").get();
            if (docSnap.exists) {
                const data = docSnap.data() || {};
                if (typeof data.reminderMessage === "string" && data.reminderMessage.trim()) {
                    cachedReminderMessage = data.reminderMessage.trim();
                    try { localStorage.setItem("cashmate_supervisor_reminder_msg_v1", cachedReminderMessage); } catch(e) {}
                }
                if (typeof data.adminWhatsapp === "string") {
                    cachedAdminWhatsapp = data.adminWhatsapp.replace(/[^\d]/g, "");
                    try { localStorage.setItem("cashmate_supervisor_whatsapp_v1", cachedAdminWhatsapp); } catch(e) {}
                }
                if (typeof data.masterHash === "string" && data.masterHash.trim()) {
                    try { localStorage.setItem(SUPERVISOR_MASTER_CACHE_KEY, data.masterHash.trim()); } catch(e) {}
                }
            }
        } catch(e) {}
    }

    async function saveSupervisorAdminWhatsapp(phone) {
        const cleanPhone = String(phone || "").replace(/[^\d]/g, "");
        cachedAdminWhatsapp = cleanPhone;
        try { localStorage.setItem("cashmate_supervisor_whatsapp_v1", cleanPhone); } catch(e) {}
        if (firestoreDb) {
            await firestoreDb.collection("cashmate_settings").doc("supervisor_config").set({
                adminWhatsapp: cleanPhone,
                updatedAt: Date.now()
            }, { merge: true });
        }
        return cleanPhone;
    }

    async function saveSupervisorReminderMessage(msg) {
        const cleanMsg = String(msg || "").trim() || DEFAULT_SUPERVISOR_REMINDER_MSG;
        cachedReminderMessage = cleanMsg;
        try { localStorage.setItem("cashmate_supervisor_reminder_msg_v1", cleanMsg); } catch(e) {}
        if (firestoreDb) {
            await firestoreDb.collection("cashmate_settings").doc("supervisor_config").set({
                reminderMessage: cleanMsg,
                updatedAt: Date.now()
            }, { merge: true });
        }
        return cleanMsg;
    }

    async function fetchAllRegisteredDevicesForSupervisor() {
        if (!firestoreDb) throw new Error("تعذر الاتصال بقاعدة البيانات السحابية");
        await fetchSupervisorConfigFromCloud();
        const snap = await firestoreDb.collection("cashmate_devices").get();
        const devices = [];
        snap.forEach((doc) => {
            const d = doc.data() || {};
            const txCount = Array.isArray(d.transactions) ? d.transactions.length : 0;
            const clCount = Array.isArray(d.clientTransactions) ? d.clientTransactions.length : 0;
            const updatedAt = typeof d.updatedAt?.toMillis === "function" ? d.updatedAt.toMillis() : d.updatedAt;
            const appTitle = typeof d.appTitle === "string" ? d.appTitle : "";
            devices.push({
                documentId: doc.id,
                deviceId: d.deviceId || doc.id,
                shopName: appTitle.trim() || "بدون اسم متجر",
                adminNotes: typeof d.adminNotes === "string" ? d.adminNotes : "",
                entriesCount: txCount + clCount,
                trialEndsAt: (typeof d.trialEndsAt === "number" && !isNaN(d.trialEndsAt) && d.trialEndsAt > 0)
                    ? d.trialEndsAt
                    : (Date.now() + DEFAULT_TRIAL_MS),
                isLicensed: Boolean(d.isLicensed),
                subscriptionLifetime: Boolean(d.isLicensed) && d.subscriptionLifetime !== false,
                updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0
            });
        });
        devices.sort((a, b) => (b.entriesCount - a.entriesCount) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
        return devices;
    }

    async function supervisorUpdateDeviceDetails(documentId, subscription, notes) {
        if (!firestoreDb || !documentId) throw new Error("تعذر الاتصال بالسحابة");
        const changes = { ...subscription };
        if (notes !== null) changes.adminNotes = notes;
        await firestoreDb.collection("cashmate_devices").doc(documentId).update(changes);
        if (subscription && currentDeviceId === documentId) applyCloudDeviceSettings(subscription);
    }

    async function supervisorDeleteDeviceDoc(targetId) {
        if (!firestoreDb || !targetId) throw new Error("تعذر الاتصال بالسحابة");
        await firestoreDb.collection("cashmate_devices").doc(targetId).delete();
    }
