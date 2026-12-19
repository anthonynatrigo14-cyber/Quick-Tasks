
// ==========================================
// QUICK TASKS - MAIN APP
// Section 1: Setup, accounts, and tasks
// ==========================================

const API = "/api";
const MAX_MESSAGE_IMAGE_BYTES = 700 * 1024;

let currentUser = null;
let squarespacePaymentUrl = null;
let tasks = [];
let taskPage = 0;
let hasMoreTasks = false;
const taskPageSize = 30;
let activeConversation = null;
let conversationGeneration = 0;
let messageLastId = 0;
let messagePollTimer = null;
let messagePollInFlight = false;
let messageSendInFlight = false;
let notificationPollTimer = null;
let notificationRefreshInFlight = false;
let notificationRefreshQueued = false;
const renderedMessageIds = new Set();
let ratingTaskId = null;
let currentView = "all";
let currentMainView = "tasks";
let inboxPollTimer = null;
let inboxRequestInFlight = false;
let inboxRefreshQueued = false;
let inboxConversations = [];

// ==========================================
// GENERAL HELPERS
// ==========================================

async function apiRequest(endpoint, options = {}) {
    const response = await fetch(`${API}${endpoint}`, {
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        },
        ...options
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(data.error || data.message || "Something went wrong.");
    }

    return data;
}

function getElement(id) {
    return document.getElementById(id);
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function showMessage(id, message) {
    const element = getElement(id);
    if (element) element.textContent = message;
}

function setAvatarImage(element, username, updatedAt) {
    if (!element) return;
    const initial = String(username || "?").charAt(0).toUpperCase();
    element.replaceChildren();

    if (!updatedAt || !username) {
        element.textContent = initial;
        return;
    }

    const image = document.createElement("img");
    image.alt = "";
    image.src = `/api/users/${encodeURIComponent(username)}/avatar?v=${encodeURIComponent(updatedAt)}`;
    image.addEventListener("error", () => {
        if (element.contains(image)) element.textContent = initial;
    }, { once: true });
    element.append(image);
}

async function prepareImageUpload(file, maxDimension, maxBytes) {
    const supportedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (!file || !supportedTypes.includes(file.type)) {
        throw new Error("Choose a JPEG, PNG, or WebP image.");
    }
    if (file.size > 15 * 1024 * 1024) {
        throw new Error("That image is too large to process. Choose one under 15 MB.");
    }

    const bitmap = await createImageBitmap(file);
    try {
        if (bitmap.width * bitmap.height > 40_000_000) {
            throw new Error("That image has too many pixels. Choose a smaller photo.");
        }

        const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Your browser could not prepare that image.");
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

        for (const quality of [0.84, 0.74, 0.64, 0.54, 0.44]) {
            const compressed = await new Promise(resolve =>
                canvas.toBlob(resolve, "image/webp", quality)
            );
            if (compressed && compressed.size <= maxBytes) return compressed;
        }
    } finally {
        bitmap.close();
    }

    throw new Error("That image is still too large after compression. Choose a simpler photo.");
}

// ==========================================
// ACCOUNT REGISTRATION
// ==========================================

let signupPhotoPreviewUrl = null;
let signupSubmitting = false;

function setSignupStep(step) {
    const screens = [
        getElement("accountCreationForm"),
        getElement("profileCreationForm"),
        getElement("signupStepComplete")
    ];
    screens.forEach((screen, index) =>
        screen?.classList.toggle("hidden", index + 1 !== step)
    );

    const labels = {
        1: "Account details",
        2: "Your profile",
        3: "Complete"
    };
    if (getElement("signupStepLabel")) {
        getElement("signupStepLabel").textContent = "Step " + step + " of 3";
    }
    if (getElement("signupStepDescription")) {
        getElement("signupStepDescription").textContent = labels[step];
    }
    if (getElement("signupProgressFill")) {
        getElement("signupProgressFill").style.width = Math.round(step / 3 * 100) + "%";
    }
}

function validateSignupDetails() {
    const username = getElement("username")?.value.trim() || "";
    const email = getElement("email");
    const password = getElement("password")?.value || "";
    const confirmation = getElement("confirmPassword")?.value || "";

    if (!username || !email?.value.trim() || !password || !confirmation) {
        return "Fill in your username, email, and both password boxes.";
    }
    if (username.length < 2 || username.length > 20) {
        return "Your username must be between 2 and 20 characters.";
    }
    if (!email.checkValidity()) {
        return "Enter a valid email address.";
    }
    if (password.length < 8 || password.length > 128) {
        return "Choose a password between 8 and 128 characters.";
    }
    if (password !== confirmation) {
        return "Those passwords do not match yet.";
    }
    return "";
}

function showSignupProfileStep() {
    const error = validateSignupDetails();
    if (error) {
        showMessage("message", error);
        return;
    }

    showMessage("message", "");
    const initial = getElement("username")?.value.trim().charAt(0).toUpperCase() || "?";
    const preview = getElement("signupPhotoPreview");
    if (preview && !getElement("signupProfilePicture")?.files?.length) {
        preview.textContent = initial;
    }
    setSignupStep(2);
    getElement("signupBio")?.focus();
}

function setSignupProfileMessage(message, isError = false) {
    const element = getElement("signupProfileMessage");
    if (!element) return;
    element.textContent = message;
    element.classList.toggle("isError", isError);
}

function resetSignupPhotoPreview() {
    if (signupPhotoPreviewUrl) URL.revokeObjectURL(signupPhotoPreviewUrl);
    signupPhotoPreviewUrl = null;

    const preview = getElement("signupPhotoPreview");
    if (preview) {
        preview.textContent =
            getElement("username")?.value.trim().charAt(0).toUpperCase() || "?";
    }
    getElement("clearSignupPhoto")?.classList.add("hidden");
}

function previewSignupPhoto(file) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        setSignupProfileMessage("Choose a JPEG, PNG, or WebP photo.", true);
        getElement("signupProfilePicture").value = "";
        return;
    }
    if (file.size > 15 * 1024 * 1024) {
        setSignupProfileMessage("Choose a photo smaller than 15 MB.", true);
        getElement("signupProfilePicture").value = "";
        return;
    }

    if (signupPhotoPreviewUrl) URL.revokeObjectURL(signupPhotoPreviewUrl);
    signupPhotoPreviewUrl = URL.createObjectURL(file);
    const image = document.createElement("img");
    image.src = signupPhotoPreviewUrl;
    image.alt = "";
    getElement("signupPhotoPreview")?.replaceChildren(image);
    getElement("clearSignupPhoto")?.classList.remove("hidden");
    setSignupProfileMessage("");
}

async function finishAccountCreation({ skipProfile = false } = {}) {
    if (signupSubmitting) return;

    const validationError = validateSignupDetails();
    if (validationError) {
        setSignupProfileMessage(validationError, true);
        setSignupStep(1);
        return;
    }

    const username = getElement("username").value.trim();
    const email = getElement("email").value.trim();
    const password = getElement("password").value;
    const bio = skipProfile ? "" : (getElement("signupBio")?.value.trim() || "");
    const profilePhoto = skipProfile
        ? null
        : getElement("signupProfilePicture")?.files?.[0];
    const actionButtons = [
        getElement("finishCreateAccount"),
        getElement("skipProfileSetup"),
        getElement("backToAccount")
    ];

    signupSubmitting = true;
    actionButtons.forEach(button => { if (button) button.disabled = true; });
    setSignupProfileMessage("Creating your account...");

    try {
        await apiRequest("/auth/register", {
            method: "POST",
            body: JSON.stringify({ username, email, password })
        });
    } catch (error) {
        setSignupProfileMessage(error.message || "Could not create your account.", true);
        actionButtons.forEach(button => { if (button) button.disabled = false; });
        signupSubmitting = false;
        return;
    }

    const profileIssues = [];
    if (bio) {
        try {
            await apiRequest("/users/profile", {
                method: "PUT",
                body: JSON.stringify({ bio })
            });
        } catch {
            profileIssues.push("bio");
        }
    }
    if (profilePhoto) {
        try {
            const image = await prepareImageUpload(profilePhoto, 720, 256 * 1024);
            await apiRequest("/users/profile/avatar", {
                method: "PUT",
                headers: { "Content-Type": image.type },
                body: image
            });
        } catch {
            profileIssues.push("profile photo");
        }
    }

    getElement("password").value = "";
    getElement("confirmPassword").value = "";
    if (signupPhotoPreviewUrl) URL.revokeObjectURL(signupPhotoPreviewUrl);
    signupPhotoPreviewUrl = null;

    if (profileIssues.length) {
        const missedItems = profileIssues.join(" and ");
        getElement("signupCompletionMessage").textContent =
            "Your account is ready. We could not save your " + missedItems +
            ", but you can add it later from your profile.";
    } else {
        getElement("signupCompletionMessage").textContent =
            "You're signed in and ready to meet your neighbors.";
    }

    signupSubmitting = false;
    setSignupStep(3);
    getElement("goToQuickTasks")?.focus();
}

getElement("accountCreationForm")?.addEventListener("submit", event => {
    event.preventDefault();
    showSignupProfileStep();
});

getElement("profileCreationForm")?.addEventListener("submit", event => {
    event.preventDefault();
    finishAccountCreation();
});

getElement("backToAccount")?.addEventListener("click", () => {
    setSignupProfileMessage("");
    setSignupStep(1);
    getElement("username")?.focus();
});

getElement("chooseSignupPhoto")?.addEventListener("click", () =>
    getElement("signupProfilePicture")?.click()
);
getElement("signupProfilePicture")?.addEventListener("change", event =>
    previewSignupPhoto(event.target.files?.[0])
);
getElement("clearSignupPhoto")?.addEventListener("click", () => {
    const input = getElement("signupProfilePicture");
    if (input) input.value = "";
    resetSignupPhotoPreview();
});
getElement("skipProfileSetup")?.addEventListener("click", () =>
    finishAccountCreation({ skipProfile: true })
);
getElement("goToQuickTasks")?.addEventListener("click", () => {
    window.location.href = "index.html";
});

// ==========================================
// ACCOUNT LOGIN
// ==========================================

const loginButton = getElement("loginButton");

if (loginButton) {
    loginButton.addEventListener("click", login);
}

async function login() {
    const email = getElement("loginEmail")?.value.trim();
    const password = getElement("loginPassword")?.value;

    if (!email || !password) {
        showMessage("loginMessage", "Enter your email and password.");
        return;
    }

    try {
        await apiRequest("/auth/login", {
            method: "POST",
            body: JSON.stringify({ email, password })
        });

        window.location.href = "index.html";
    } catch (error) {
        showMessage("loginMessage", error.message);
    }
}

// ==========================================
// LOGOUT
// ==========================================

async function logout() {
    try {
        await apiRequest("/auth/logout", {
            method: "POST"
        });
    } catch (error) {
        console.error("Logout error:", error);
    }

    window.location.href = "login.html";
}

window.logout = logout;
getElement("logoutButton")?.addEventListener("click", logout);

// ==========================================
// APP STARTUP AND LOGIN CHECK
// ==========================================

async function initializeApp() {
    const isMainPage = !!getElement("tasks");

    if (!isMainPage) return;

    try {
        const paymentConfig = await apiRequest("/payments/config");
        squarespacePaymentUrl = paymentConfig.squarespaceEnabled
            ? paymentConfig.squarespacePaymentUrl
            : null;

        const result = await apiRequest("/auth/me");
        currentUser = result.user || result;

        const welcome = getElement("welcomeMessage");
        if (welcome) {
            welcome.textContent = `Welcome, ${currentUser.username}!`;
        }

        await loadTasksFromBackend();
        await updateProfile();
        await updateNotifications();
        startNotificationPolling();
        loadInbox({ quiet: true });

    } catch (error) {
        console.error("Session check failed:", error);
        window.location.href = "login.html";
    }
}

document.addEventListener("DOMContentLoaded", initializeApp);

document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !currentUser) return;
    if (activeConversation) loadNewMessages();
    updateNotifications();
    if (currentMainView === "inbox") loadInbox({ quiet: true });
});

// ==========================================
// LOAD TASKS FROM DATABASE
// ==========================================

async function loadTasksFromBackend({ append = false } = {}) {
    try {
        const page = append ? taskPage + 1 : 1;
        const result = await apiRequest(`/tasks?page=${page}&limit=${taskPageSize}`);

        const incoming = Array.isArray(result)
            ? result
            : (result.tasks || []);

        tasks = append ? [...tasks, ...incoming] : incoming;
        taskPage = page;
        hasMoreTasks = Boolean(result.pagination?.hasMore);

        displayTasks();
        updateTaskCounts();
        const loadMoreButton = getElement("loadMoreTasks");
        if (loadMoreButton) loadMoreButton.classList.toggle("hidden", !hasMoreTasks);

    } catch (error) {
        console.error("Could not load tasks:", error);

        const container = getElement("tasks");
        if (container) {
            container.innerHTML = `<p>Could not load tasks: ${escapeHTML(error.message)}</p>`;
        }
    }
}

// ==========================================
// DISPLAY TASKS
// ==========================================

function displayTasks() {
    const container = getElement("tasks");
    if (!container) return;

    const search = (getElement("taskSearch")?.value || "").toLowerCase();
    const category = getElement("categoryFilter")?.value || "all";
    const sort = getElement("sortTasks")?.value || "newest";

    let filtered = tasks.filter(task => {
        const name = task.name || "";
        const description = task.description || "";

        const matchesSearch =
            name.toLowerCase().includes(search) ||
            description.toLowerCase().includes(search);

        const matchesCategory =
            category === "all" ||
            task.category === category;

        let matchesView = true;

        if (currentView === "available") {
            matchesView = task.status === "Available";
        } else if (currentView === "accepted") {
            matchesView = task.status === "Accepted";
        } else if (currentView === "completed") {
            matchesView = task.status === "Completed";
        } else if (currentView === "my") {
            matchesView = task.posted_by === currentUser?.id ||
                task.accepted_by === currentUser?.id;
        }

        return matchesSearch && matchesCategory && matchesView;
    });

    if (sort === "highest") {
        filtered.sort((a, b) => Number(b.pay) - Number(a.pay));
    } else if (sort === "lowest") {
        filtered.sort((a, b) => Number(a.pay) - Number(b.pay));
    }

    container.innerHTML = "";

    if (filtered.length === 0) {
        container.innerHTML = "<p>No tasks found.</p>";
    } else {
        filtered.forEach(task => {
            container.appendChild(createTaskCard(task));
        });
    }

    const count = getElement("taskCount");
    if (count) count.textContent = filtered.length;

    const title = getElement("taskSectionTitle");
    if (title) {
        const titles = {
            all: "All Tasks",
            available: "Available Tasks",
            accepted: "Accepted Tasks",
            my: "My Tasks",
            completed: "Completed Tasks"
        };

        title.textContent = titles[currentView] || "Tasks";
    }
}

// ==========================================
// CREATE A TASK CARD
// ==========================================

function parseTaskTimestamp(value) {
    if (!value) return null;

    let timestamp = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp)) {
        timestamp = timestamp.replace(" ", "T") + "Z";
    }

    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : date;
}

function formatTaskPostedAt(value) {
    const date = parseTaskTimestamp(value);
    if (!date) return null;

    return {
        date,
        label: new Intl.DateTimeFormat(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit"
        }).format(date)
    };
}

function createTaskCard(task) {
    const card = document.createElement("div");
    card.className = "task";

    const isOwner = task.posted_by === currentUser?.id;
    const isAcceptedByMe = task.accepted_by === currentUser?.id;
    const heading = document.createElement("div");
    heading.className = "taskTop";
    const title = document.createElement("h2");
    title.textContent = task.name;
    const pay = document.createElement("span");
    pay.className = "taskPay";
    pay.textContent = `$${Number(task.pay).toFixed(2)}`;
    heading.append(title, pay);

    const status = document.createElement("span");
    status.className = `taskStatus status${task.status}`;
    status.textContent = task.status;

    const poster = document.createElement("p");
    poster.className = "taskPoster";
    poster.append(document.createTextNode("Posted by: "));
    const posterName = document.createElement("span");
    posterName.textContent = task.posted_by_username;
    posterName.addEventListener("click", () =>
        openProfileModal(task.posted_by_username)
    );
    poster.append(posterName);

    const postedAt = formatTaskPostedAt(task.created_at);
    const postedAtElement = postedAt ? document.createElement("time") : null;
    if (postedAtElement) {
        postedAtElement.className = "taskPostedAt";
        postedAtElement.dateTime = postedAt.date.toISOString();
        postedAtElement.textContent = "Posted " + postedAt.label;
        postedAtElement.title = "Posted " + postedAt.date.toLocaleString();
    }

    const location = document.createElement("p");
    location.className = "taskLocation";
    location.textContent = task.location;

    const category = document.createElement("span");
    category.className = "taskCategory";
    category.textContent = task.category || "Other";

    const description = document.createElement("p");
    description.className = "taskDescription";
    description.textContent = task.description;

    const buttons = document.createElement("div");
    buttons.className = "taskButtons";
    const addButton = (label, className, action) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        button.addEventListener("click", action);
        buttons.append(button);
    };

    if (task.status === "Available" && !isOwner) {
        addButton("Accept Task", "acceptButton", () => acceptTask(task.id));
    }
    if (task.status === "Accepted" && isAcceptedByMe) {
        addButton("Mark Complete", "acceptButton completeButton", () => completeTask(task.id));
    }
    if (task.status === "Accepted" && (isOwner || isAcceptedByMe)) {
        addButton("Message", "messageButton", () => openConversation(task.id));
    }
    if (task.status === "Completed" && (isOwner || isAcceptedByMe)) {
        addButton("Rate User", "rateButton", () => openRatingModal(task.id));
    }
    if (task.status === "Completed" && isOwner && squarespacePaymentUrl) {
        addButton(`Pay $${Number(task.pay).toFixed(2)} by card`, "messageButton", () => {
            window.open(squarespacePaymentUrl, "_blank", "noopener,noreferrer");
        });
    }
    if (isOwner && task.status === "Available") {
        addButton("Edit", "editButton", () => editTask(task.id));
        addButton("Delete", "deleteButton", () => deleteTask(task.id));
    }

    card.append(heading, status, poster);
    if (postedAtElement) card.append(postedAtElement);
    card.append(location, category, description, buttons);

    return card;
}

// ==========================================
// TASK FILTERS AND NAVIGATION
// ==========================================

document.querySelectorAll(".filterButton").forEach(button => {
    button.addEventListener("click", () => {
        document.querySelectorAll(".filterButton").forEach(item => {
            item.classList.remove("activeFilter");
        });

        button.classList.add("activeFilter");
        currentView = button.dataset.filter || "all";
        displayTasks();
    });
});

function setMainView(view) {
    currentMainView = view === "inbox" ? "inbox" : "tasks";
    const showingInbox = currentMainView === "inbox";
    getElement("marketplaceView")?.classList.toggle("hidden", showingInbox);
    getElement("inboxView")?.classList.toggle("hidden", !showingInbox);

    const tasksTab = getElement("tasksTab");
    const inboxTab = getElement("inboxTab");
    tasksTab?.classList.toggle("activeNavTab", !showingInbox);
    inboxTab?.classList.toggle("activeNavTab", showingInbox);
    if (showingInbox) {
        tasksTab?.removeAttribute("aria-current");
        inboxTab?.setAttribute("aria-current", "page");
    } else {
        inboxTab?.removeAttribute("aria-current");
        tasksTab?.setAttribute("aria-current", "page");
    }

    if (showingInbox) {
        loadInbox();
        startInboxPolling();
    } else {
        stopInboxPolling();
    }
}

getElement("tasksTab")?.addEventListener("click", () => setMainView("tasks"));
getElement("inboxTab")?.addEventListener("click", () => setMainView("inbox"));

function formatInboxDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit"
    }).format(date);
}

function renderInbox() {
    const list = getElement("inboxList");
    if (!list) return;
    list.replaceChildren();

    const count = getElement("inboxCount");
    if (count) {
        count.textContent = String(inboxConversations.length);
        count.classList.toggle("hidden", inboxConversations.length === 0);
    }
    const summary = getElement("inboxSummary");
    if (summary) {
        summary.textContent = inboxConversations.length === 1
            ? "1 conversation"
            : `${inboxConversations.length} conversations`;
    }
    getElement("inboxTab")?.setAttribute(
        "aria-label",
        inboxConversations.length
            ? `Inbox, ${inboxConversations.length} conversations`
            : "Inbox"
    );

    if (inboxConversations.length === 0) {
        const empty = document.createElement("div");
        empty.className = "inboxEmpty";
        const title = document.createElement("h3");
        title.textContent = "No conversations yet";
        const detail = document.createElement("p");
        detail.textContent = "When a task is accepted and someone sends a message, the conversation will appear here.";
        const browse = document.createElement("button");
        browse.type = "button";
        browse.className = "secondaryButton";
        browse.textContent = "Browse tasks";
        browse.addEventListener("click", () => setMainView("tasks"));
        empty.append(title, detail, browse);
        list.append(empty);
        return;
    }

    inboxConversations.forEach(conversation => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "inboxConversation";
        card.addEventListener("click", () => openConversation(conversation.task_id));

        const avatar = document.createElement("span");
        avatar.className = "inboxAvatar";
        avatar.setAttribute("aria-hidden", "true");
        avatar.textContent = String(conversation.other_username || "N").slice(0, 1).toUpperCase();

        const content = document.createElement("span");
        content.className = "inboxConversationContent";
        const top = document.createElement("span");
        top.className = "inboxConversationTop";
        const name = document.createElement("strong");
        name.className = "inboxPersonName";
        name.textContent = conversation.other_username || "Neighbor";
        const date = document.createElement("time");
        date.className = "inboxDate";
        date.textContent = formatInboxDate(conversation.latest_message_at);
        if (conversation.latest_message_at) date.dateTime = conversation.latest_message_at;
        top.append(name, date);

        const task = document.createElement("span");
        task.className = "inboxTaskName";
        task.textContent = conversation.task_name || "Task conversation";

        const preview = document.createElement("span");
        preview.className = "inboxPreview";
        const sentByMe = Number(conversation.latest_sender_id) === Number(currentUser?.id);
        const senderLabel = sentByMe ? "You: " : `${conversation.latest_sender_username || conversation.other_username}: `;
        const latestPreview = conversation.latest_has_image
            ? "Photo attachment"
            : (conversation.latest_message || "");
        preview.textContent = `${senderLabel}${latestPreview}`;
        content.append(top, task, preview);

        const status = document.createElement("span");
        status.className = `inboxTaskStatus status${conversation.task_status || "Accepted"}`;
        status.textContent = conversation.task_status || "Accepted";
        card.append(avatar, content, status);
        list.append(card);
    });
}

async function loadInbox({ quiet = false } = {}) {
    if (!currentUser) return;
    if (inboxRequestInFlight) {
        inboxRefreshQueued = true;
        return;
    }
    inboxRequestInFlight = true;
    const list = getElement("inboxList");
    if (!quiet && list && inboxConversations.length === 0) {
        const loading = document.createElement("p");
        loading.className = "inboxEmptyMessage";
        loading.textContent = "Loading your messages…";
        list.replaceChildren(loading);
    }

    try {
        const result = await apiRequest("/conversations");
        inboxConversations = Array.isArray(result.conversations) ? result.conversations : [];
        renderInbox();
    } catch (error) {
        console.error("Could not load inbox:", error);
        if (!quiet && list) {
            list.replaceChildren();
            const problem = document.createElement("div");
            problem.className = "inboxEmpty";
            const detail = document.createElement("p");
            detail.textContent = "Your messages could not load.";
            const retry = document.createElement("button");
            retry.type = "button";
            retry.textContent = "Try again";
            retry.addEventListener("click", () => loadInbox());
            problem.append(detail, retry);
            list.append(problem);
        }
    } finally {
        inboxRequestInFlight = false;
        if (inboxRefreshQueued) {
            inboxRefreshQueued = false;
            loadInbox({ quiet: true });
        }
    }
}

function startInboxPolling() {
    stopInboxPolling();
    inboxPollTimer = window.setInterval(() => {
        if (document.visibilityState === "visible") loadInbox({ quiet: true });
    }, 10000);
}

function stopInboxPolling() {
    if (inboxPollTimer) window.clearInterval(inboxPollTimer);
    inboxPollTimer = null;
}

getElement("loadMoreTasks")?.addEventListener("click", () =>
    loadTasksFromBackend({ append: true })
);

["taskSearch", "categoryFilter", "sortTasks"].forEach(id => {
    const element = getElement(id);

    if (element) {
        element.addEventListener("input", displayTasks);
        element.addEventListener("change", displayTasks);
    }
});

// ==========================================
// ACCEPT TASK
// ==========================================

async function acceptTask(id) {
    try {
        await apiRequest(`/tasks/${id}/accept`, {
            method: "PUT"
        });

        await loadTasksFromBackend();
        await updateProfile();

    } catch (error) {
        alert(error.message);
    }
}

window.acceptTask = acceptTask;

// ==========================================
// COMPLETE TASK
// ==========================================

async function completeTask(id) {
    if (!confirm("Are you sure this task is finished?")) return;

    try {
        await apiRequest(`/tasks/${id}/complete`, {
            method: "PUT"
        });

        await loadTasksFromBackend();
        await updateProfile();

    } catch (error) {
        alert(error.message);
    }
}

window.completeTask = completeTask;

// ==========================================
// POST A TASK
// ==========================================

async function postTask() {
    const name = getElement("TaskName")?.value.trim();
    const description = getElement("taskDescription")?.value.trim();
    const pay = getElement("taskPay")?.value;
    const location = getElement("taskLocation")?.value.trim();
    const category = getElement("taskCategory")?.value;

    if (!name || !description || !pay || !location || !category) {
        alert("Please fill in every task field.");
        return;
    }

    if (Number(pay) <= 0) {
        alert("Pay must be greater than zero.");
        return;
    }

    try {
        await apiRequest("/tasks", {
            method: "POST",
            body: JSON.stringify({
                name,
                description,
                pay: Number(pay),
                location,
                category
            })
        });

        getElement("TaskName").value = "";
        getElement("taskDescription").value = "";
        getElement("taskPay").value = "";
        getElement("taskLocation").value = "";

        await loadTasksFromBackend();
        await updateProfile();

        alert("Task posted successfully!");

    } catch (error) {
        alert(error.message);
    }
}

window.postTask = postTask;

// ==========================================
// DELETE TASK
// ==========================================

async function deleteTask(id) {
    if (!confirm("Delete this task?")) return;

    try {
        await apiRequest(`/tasks/${id}`, {
            method: "DELETE"
        });

        await loadTasksFromBackend();
        await updateProfile();

    } catch (error) {
        alert(error.message);
    }
}

window.deleteTask = deleteTask;

// ==========================================
// UPDATE TASK COUNTS
// ==========================================

function updateTaskCounts() {
    const posted = tasks.filter(task =>
        task.posted_by === currentUser?.id
    ).length;

    const accepted = tasks.filter(task =>
        task.accepted_by === currentUser?.id
    ).length;

    const completed = tasks.filter(task =>
        task.status === "Completed" &&
        (task.posted_by === currentUser?.id ||
         task.accepted_by === currentUser?.id)
    ).length;

    if (getElement("postedCount")) {
        getElement("postedCount").textContent = posted;
    }

    if (getElement("acceptedCount")) {
        getElement("acceptedCount").textContent = accepted;
    }

    if (getElement("completedCount")) {
        getElement("completedCount").textContent = completed;
    }
}

// ==========================================
// QUICK TASKS - SECTION 2
// Profiles, messaging, ratings, notifications
// ==========================================

// ==========================================
// UPDATE MY PROFILE
// ==========================================

async function updateProfile() {
    if (!currentUser) return;

    try {
        const result = await apiRequest("/users/profile");
        const profile = result.user || result.profile || result;

        const username = profile.username || currentUser.username;
        const email = profile.email || currentUser.email || "";
        const bio = profile.bio || "";

        if (getElement("profileUsername")) {
            getElement("profileUsername").textContent = username;
        }

        if (getElement("profileEmail")) {
            getElement("profileEmail").textContent = email;
        }

        if (getElement("profileBio")) {
            getElement("profileBio").textContent = bio || "No bio added yet.";
        }

        if (getElement("profileBioInput")) {
            getElement("profileBioInput").value = bio;
        }

        if (getElement("ratingDisplay")) {
            getElement("ratingDisplay").textContent =
                profile.average_rating ?? "New";
        }

        if (getElement("profileAvatar")) {
            setAvatarImage(getElement("profileAvatar"), username, profile.avatar_updated_at);
        }

        setAvatarImage(getElement("headerProfileAvatar"), username, profile.avatar_updated_at);

        updateTaskCounts();
        return profile;

    } catch (error) {
        console.error("Profile loading error:", error);
    }
}

// ==========================================
// SAVE PROFILE
// ==========================================

async function saveProfile() {
    const bio = getElement("profileBioInput")?.value.trim();

    if (bio === undefined) return;

    try {
        await apiRequest("/users/profile", {
            method: "PUT",
            body: JSON.stringify({ bio })
        });

        await updateProfile();
        alert("Profile saved!");

    } catch (error) {
        alert(error.message);
    }
}

window.saveProfile = saveProfile;

// ==========================================
// VIEW ANOTHER USER'S PROFILE
// ==========================================

async function openProfileModal(username, editable = false) {
    try {
        const result = await apiRequest(
            `/users/${encodeURIComponent(username)}`
        );

        const user = result.user || result;

        setAvatarImage(getElement("viewProfileAvatar"), user.username, user.avatar_updated_at);
        getElement("viewProfileAvatar")?.setAttribute(
            "aria-label",
            user.avatar_updated_at ? `${user.username}'s profile photo` : `${user.username}'s profile initials`
        );

        if (getElement("viewProfileUsername")) {
            getElement("viewProfileUsername").textContent =
                user.username || "User";
        }

        if (getElement("viewProfileBio")) {
            getElement("viewProfileBio").textContent =
                user.bio || "No bio added yet.";
        }

        if (getElement("viewPostedCount")) {
            getElement("viewPostedCount").textContent =
                user.posted_count ?? 0;
        }

        if (getElement("viewCompletedCount")) {
            getElement("viewCompletedCount").textContent =
                user.completed_count ?? 0;
        }

        if (getElement("viewRating")) {
            getElement("viewRating").textContent =
                user.average_rating ?? "No ratings yet";
        }

        getElement("myProfileControls")?.classList.toggle("hidden", !editable);
        if (editable) {
            if (getElement("modalProfileBio")) getElement("modalProfileBio").value = user.bio || "";
            getElement("profileEditorStatus").textContent = "";
            getElement("profileEditorStatus")?.classList.remove("isError");
            getElement("removeProfilePictureButton")?.classList.toggle("hidden", !user.avatar_updated_at);
        }

        if (getElement("profileModal")) {
            getElement("profileModal").classList.remove("hidden");
        }

    } catch (error) {
        alert(error.message);
    }
}

window.openProfileModal = openProfileModal;

async function openMyProfile() {
    if (currentUser?.username) await openProfileModal(currentUser.username, true);
}

getElement("myProfileButton")?.addEventListener("click", openMyProfile);

function setProfileEditorStatus(message, isError = false) {
    const status = getElement("profileEditorStatus");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("isError", isError);
}

async function uploadProfilePicture(file) {
    if (!file || !currentUser) return;
    const input = getElement("profilePictureInput");
    setProfileEditorStatus("Preparing your photo…");

    try {
        const image = await prepareImageUpload(file, 720, 256 * 1024);
        setProfileEditorStatus("Saving your photo…");
        await apiRequest("/users/profile/avatar", {
            method: "PUT",
            headers: { "Content-Type": image.type },
            body: image
        });
        const profile = await updateProfile();
        setAvatarImage(getElement("viewProfileAvatar"), profile?.username, profile?.avatar_updated_at);
        getElement("removeProfilePictureButton")?.classList.remove("hidden");
        setProfileEditorStatus("Profile photo updated.");
    } catch (error) {
        setProfileEditorStatus(error.message || "Could not save your photo.", true);
    } finally {
        if (input) input.value = "";
    }
}

getElement("profilePictureButton")?.addEventListener("click", () =>
    getElement("profilePictureInput")?.click()
);
getElement("profilePictureInput")?.addEventListener("change", event =>
    uploadProfilePicture(event.target.files?.[0])
);

async function removeProfilePicture() {
    setProfileEditorStatus("Removing your photo…");
    try {
        await apiRequest("/users/profile/avatar", { method: "DELETE" });
        const profile = await updateProfile();
        setAvatarImage(getElement("viewProfileAvatar"), profile?.username, null);
        getElement("removeProfilePictureButton")?.classList.add("hidden");
        setProfileEditorStatus("Profile photo removed.");
    } catch (error) {
        setProfileEditorStatus(error.message || "Could not remove your photo.", true);
    }
}

getElement("removeProfilePictureButton")?.addEventListener("click", removeProfilePicture);

async function saveMyProfile() {
    const bio = getElement("modalProfileBio")?.value.trim();
    if (bio === undefined) return;
    setProfileEditorStatus("Saving your profile…");
    try {
        await apiRequest("/users/profile", {
            method: "PUT",
            body: JSON.stringify({ bio })
        });
        await updateProfile();
        if (getElement("viewProfileBio")) getElement("viewProfileBio").textContent = bio || "No bio added yet.";
        setProfileEditorStatus("Profile saved.");
    } catch (error) {
        setProfileEditorStatus(error.message || "Could not save your profile.", true);
    }
}

getElement("saveMyProfileButton")?.addEventListener("click", saveMyProfile);

function closeProfileModal() {
    if (getElement("profileModal")) {
        getElement("profileModal").classList.add("hidden");
    }
}

window.closeProfileModal = closeProfileModal;

// ==========================================
// MESSAGING
// ==========================================

async function openConversation(taskId) {
    stopMessagePolling();
    activeConversation = Number(taskId);
    const generation = ++conversationGeneration;
    messageLastId = 0;
    renderedMessageIds.clear();

    const task = tasks.find(item => Number(item.id) === Number(taskId));

    if (getElement("currentConversation")) {
        getElement("currentConversation").textContent = task ? task.name : "Conversation";
    }

    getElement("messages")?.replaceChildren(createMessageNote("Loading messages…"));
    getElement("newMessagesButton")?.classList.add("hidden");
    setMessageStatus("");

    getElement("conversationPanel")?.classList.remove("hidden");
    setMessageConnectionState("connecting");

    const result = await loadMessages({ initial: true, generation });
    if (generation === conversationGeneration && activeConversation) {
        setMessageConnectionState(result.ok ? "live" : "retrying");
        startMessagePolling(generation);
        getElement("messageInput")?.focus();
    }
}

window.openConversation = openConversation;

function createMessageNote(text) {
    const note = document.createElement("p");
    note.className = "emptyMessage";
    note.textContent = text;
    return note;
}

function formatMessageTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

function appendConversationMessage(message) {
    const container = getElement("messages");
    if (!container) return;
    const id = Number(message.id);
    if (Number.isSafeInteger(id) && renderedMessageIds.has(id)) return;

    const stream = container.parentElement;
    const wasAtBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 56;
    container.querySelector(".emptyMessage")?.remove();

    const item = document.createElement("article");
    const ownMessage = Number(message.sender_id) === Number(currentUser?.id);
    item.className = `message ${ownMessage ? "messageOwn" : "messageIncoming"}`;
    if (Number.isSafeInteger(id)) item.dataset.messageId = String(id);

    const meta = document.createElement("div");
    meta.className = "messageMeta";
    const sender = document.createElement("span");
    sender.className = "messageSender";
    sender.textContent = ownMessage ? "You" : (message.sender_username || message.username || "Neighbor");
    const time = document.createElement("time");
    time.className = "messageTime";
    time.textContent = formatMessageTime(message.created_at);
    if (message.created_at) time.dateTime = message.created_at;
    meta.append(sender, time);

    const body = document.createElement("p");
    body.className = "messageBody";
    body.textContent = message.message || message.content || "";
    item.append(meta);
    if (body.textContent && !(message.has_image && body.textContent === "Photo")) {
        item.append(body);
    }

    if (message.has_image && Number.isSafeInteger(id)) {
        const imageLink = document.createElement("a");
        imageLink.className = "messageImageLink";
        imageLink.href = `/api/messages/${activeConversation}/${id}/image`;
        imageLink.target = "_blank";
        imageLink.rel = "noopener noreferrer";
        const image = document.createElement("img");
        image.className = "messageImage";
        image.src = imageLink.href;
        image.alt = `Photo sent by ${sender.textContent}`;
        image.loading = "lazy";
        imageLink.append(image);
        item.append(imageLink);
    }

    container.append(item);

    if (Number.isSafeInteger(id)) {
        renderedMessageIds.add(id);
        messageLastId = Math.max(messageLastId, id);
    }

    if (wasAtBottom || ownMessage) {
        stream.scrollTop = stream.scrollHeight;
        getElement("newMessagesButton")?.classList.add("hidden");
    } else if (!ownMessage) {
        getElement("newMessagesButton")?.classList.remove("hidden");
    }
}

async function loadMessages({ initial = false, generation = conversationGeneration } = {}) {
    const taskId = activeConversation;
    if (!taskId) return { ok: false, count: 0 };

    try {
        const suffix = initial ? "" : `?after=${encodeURIComponent(messageLastId)}`;
        const result = await apiRequest(`/messages/${taskId}${suffix}`);
        if (generation !== conversationGeneration || taskId !== activeConversation) {
            return { ok: false, count: 0 };
        }

        const messages = Array.isArray(result)
            ? result
            : (result.messages || []);

        const container = getElement("messages");
        if (!container) return { ok: false, count: 0 };
        if (initial) {
            container.replaceChildren();
            messageLastId = 0;
            renderedMessageIds.clear();
        }

        messages.forEach(appendConversationMessage);
        if (!messages.length && initial) {
            container.append(createMessageNote("No messages yet. Start the conversation."));
        }
        if (initial) container.parentElement.scrollTop = container.parentElement.scrollHeight;
        if (messages.some(message => Number(message.sender_id) !== Number(currentUser?.id))) {
            updateNotifications();
            if (currentMainView === "inbox") loadInbox({ quiet: true });
        }
        setMessageConnectionState("live");
        return { ok: true, count: messages.length };

    } catch (error) {
        console.error("Message loading error:", error);
        setMessageConnectionState("retrying");
        if (initial && getElement("messages")) {
            getElement("messages").replaceChildren(createMessageNote("Messages could not load. Retrying…"));
        }
        return { ok: false, count: 0 };
    }
}

function loadNewMessages() {
    if (!activeConversation || messagePollInFlight || document.visibilityState === "hidden") return;
    messagePollInFlight = true;
    const generation = conversationGeneration;
    loadMessages({ generation }).finally(() => {
        if (generation === conversationGeneration) messagePollInFlight = false;
    });
}

function startMessagePolling(generation) {
    stopMessagePolling();
    messagePollTimer = window.setInterval(() => {
        if (generation === conversationGeneration) loadNewMessages();
    }, 2000);
}

function stopMessagePolling() {
    if (messagePollTimer) window.clearInterval(messagePollTimer);
    messagePollTimer = null;
    messagePollInFlight = false;
}

function setMessageConnectionState(state) {
    const indicator = getElement("messageConnectionState");
    if (!indicator) return;
    indicator.dataset.state = state;
    const label = indicator.querySelector(".connectionLabel");
    if (label) label.textContent = state === "live" ? "Live" : state === "retrying" ? "Reconnecting" : "Connecting";
    indicator.setAttribute("aria-label", state === "live" ? "Messages are up to date" : "Message connection is reconnecting");
}

function setMessageStatus(message, isError = false) {
    const status = getElement("messageStatus");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("isError", isError);
}

async function sendMessage() {
    const input = getElement("messageInput");
    const message = input?.value.trim();

    if (!message || !activeConversation || messageSendInFlight) return;
    const taskId = activeConversation;
    const generation = conversationGeneration;
    const sendButton = getElement("sendMessageButton");
    messageSendInFlight = true;
    if (sendButton) sendButton.disabled = true;
    setMessageStatus("Sending…");

    try {
        const result = await apiRequest("/messages", {
            method: "POST",
            body: JSON.stringify({ taskId, message })
        });

        if (generation !== conversationGeneration || taskId !== activeConversation) return;
        appendConversationMessage(result.message || {
            id: Date.now(), sender_id: currentUser?.id, sender_username: currentUser?.username,
            message, created_at: new Date().toISOString()
        });
        if (input.value.trim() === message) input.value = "";
        setMessageStatus("");
        input.focus();
        if (currentMainView === "inbox") loadInbox({ quiet: true });

    } catch (error) {
        setMessageStatus(error.message || "Your message could not be sent. Please try again.", true);
    } finally {
        messageSendInFlight = false;
        if (sendButton) sendButton.disabled = false;
    }
}

window.sendMessage = sendMessage;

getElement("messageForm")?.addEventListener("submit", event => {
    event.preventDefault();
    sendMessage();
});

async function sendImageMessage(file) {
    if (!file || !activeConversation || messageSendInFlight) return;
    const taskId = activeConversation;
    const generation = conversationGeneration;
    const sendButton = getElement("sendImageButton");
    const input = getElement("messageImageInput");
    messageSendInFlight = true;
    if (sendButton) sendButton.disabled = true;
    setMessageStatus("Preparing your photo…");

    try {
        const image = await prepareImageUpload(file, 1280, MAX_MESSAGE_IMAGE_BYTES);
        setMessageStatus("Sending photo…");
        const result = await apiRequest(`/messages/${taskId}/image`, {
            method: "POST",
            headers: { "Content-Type": image.type },
            body: image
        });

        if (generation !== conversationGeneration || taskId !== activeConversation) return;
        appendConversationMessage(result.message);
        setMessageStatus("Photo sent.");
        if (currentMainView === "inbox") loadInbox({ quiet: true });
        window.setTimeout(() => {
            if (getElement("messageStatus")?.textContent === "Photo sent.") setMessageStatus("");
        }, 1800);
    } catch (error) {
        setMessageStatus(error.message || "Could not send your photo.", true);
    } finally {
        messageSendInFlight = false;
        if (sendButton) sendButton.disabled = false;
        if (input) input.value = "";
    }
}

getElement("sendImageButton")?.addEventListener("click", () =>
    getElement("messageImageInput")?.click()
);
getElement("messageImageInput")?.addEventListener("change", event =>
    sendImageMessage(event.target.files?.[0])
);

getElement("newMessagesButton")?.addEventListener("click", () => {
    const stream = getElement("messages")?.parentElement;
    if (stream) stream.scrollTo({ top: stream.scrollHeight, behavior: "smooth" });
    getElement("newMessagesButton")?.classList.add("hidden");
});

function closeConversation() {
    stopMessagePolling();
    conversationGeneration += 1;
    activeConversation = null;
    getElement("conversationPanel")?.classList.add("hidden");
}

window.closeConversation = closeConversation;
getElement("closeConversationButton")?.addEventListener("click", closeConversation);

// ==========================================
// RATINGS
// ==========================================

function openRatingModal(taskId) {
    ratingTaskId = taskId;

    const task = tasks.find(item => Number(item.id) === Number(taskId));

    if (getElement("ratingTaskName")) {
        getElement("ratingTaskName").textContent =
            task ? task.name : "Completed Task";
    }

    if (getElement("ratingModal")) {
        getElement("ratingModal").classList.remove("hidden");
    }
}

window.openRatingModal = openRatingModal;

function closeRatingModal() {
    ratingTaskId = null;

    if (getElement("ratingModal")) {
        getElement("ratingModal").classList.add("hidden");
    }
}

window.closeRatingModal = closeRatingModal;

async function submitRating(stars) {
    if (!ratingTaskId) return;
    const task = tasks.find(item => Number(item.id) === Number(ratingTaskId));
    if (!task) return;
    const ratedUserId = task.posted_by === currentUser?.id
        ? task.accepted_by
        : task.posted_by;

    try {
        await apiRequest("/ratings", {
            method: "POST",
            body: JSON.stringify({
                taskId: ratingTaskId,
                ratedUserId,
                rating: stars,
                comment: ""
            })
        });

        closeRatingModal();
        alert("Rating submitted!");

        await updateProfile();

    } catch (error) {
        alert(error.message);
    }
}

window.submitRating = submitRating;

// ==========================================
// NOTIFICATIONS
// ==========================================

async function updateNotifications() {
    if (!currentUser) return;
    if (notificationRefreshInFlight) {
        notificationRefreshQueued = true;
        return;
    }
    notificationRefreshInFlight = true;
    try {
        const result = await apiRequest("/notifications");

        const notifications = Array.isArray(result)
            ? result
            : (result.notifications || []);

        const list = getElement("notificationsList");
        const count = getElement("notificationCount");

        const unread = notifications.filter(item => !item.is_read);

        if (count) {
            count.textContent = unread.length;
            count.style.display = unread.length ? "grid" : "none";
            getElement("notificationsButton")?.setAttribute(
                "aria-label",
                unread.length ? `Notifications, ${unread.length} unread` : "Notifications"
            );
        }

        const panel = getElement("notificationsPanel");
        if (!list || panel?.classList.contains("hidden")) return;
        list.replaceChildren();

        if (notifications.length === 0) {
            const empty = document.createElement("p");
            empty.className = "notificationEmpty";
            empty.textContent = "You’re all caught up. New updates will show here.";
            list.append(empty);
            return;
        }

        notifications.forEach(notification => {
            const unreadItem = !notification.is_read;
            const item = document.createElement(unreadItem ? "button" : "article");
            if (unreadItem) item.type = "button";
            item.className = "notificationItem";
            if (unreadItem) item.classList.add("unread");

            const icon = document.createElement("span");
            icon.className = "notificationIcon";
            icon.setAttribute("aria-hidden", "true");
            icon.textContent = notification.type === "message" ? "M" :
                notification.type === "completed" ? "✓" : "•";

            const content = document.createElement("span");
            content.className = "notificationContent";
            const message = document.createElement("span");
            message.className = "notificationMessage";
            message.textContent = notification.message || "You have a new update.";
            const time = document.createElement("time");
            time.className = "notificationTime";
            const date = new Date(notification.created_at);
            time.textContent = Number.isNaN(date.getTime()) ? "" :
                new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
            if (notification.created_at) time.dateTime = notification.created_at;
            content.append(message, time);
            item.append(icon, content);

            if (unreadItem) {
                const dot = document.createElement("span");
                dot.className = "notificationUnreadDot";
                dot.setAttribute("aria-label", "Unread");
                item.append(dot);
                item.addEventListener("click", () => markNotificationRead(notification.id));
            }

            list.appendChild(item);
        });

    } catch (error) {
        console.error("Notification loading error:", error);
    } finally {
        notificationRefreshInFlight = false;
        if (notificationRefreshQueued) {
            notificationRefreshQueued = false;
            updateNotifications();
        }
    }
}

function startNotificationPolling() {
    if (notificationPollTimer) window.clearInterval(notificationPollTimer);
    notificationPollTimer = window.setInterval(() => {
        if (currentUser && document.visibilityState === "visible") updateNotifications();
    }, 15000);
}

async function markNotificationRead(id) {
    try {
        await apiRequest(`/notifications/${id}/read`, { method: "PUT" });
        await updateNotifications();
    } catch (error) {
        console.error("Could not mark notification as read:", error);
    }
}

async function toggleNotifications() {
    const panel = getElement("notificationsPanel");
    if (!panel) return;

    const opening = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !opening);
    getElement("notificationsButton")?.setAttribute("aria-expanded", String(opening));

    if (opening) {
        await updateNotifications();
        getElement("closeNotificationsButton")?.focus();
    } else {
        getElement("notificationsButton")?.focus();
    }
}

window.toggleNotifications = toggleNotifications;

getElement("closeNotificationsButton")?.addEventListener("click", () => {
    getElement("notificationsPanel")?.classList.add("hidden");
    getElement("notificationsButton")?.setAttribute("aria-expanded", "false");
    getElement("notificationsButton")?.focus();
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !getElement("notificationsPanel")?.classList.contains("hidden")) {
        getElement("notificationsPanel")?.classList.add("hidden");
        getElement("notificationsButton")?.setAttribute("aria-expanded", "false");
        getElement("notificationsButton")?.focus();
    }
});

// ==========================================
// EDIT TASK
// ==========================================

async function editTask(id) {
    const task = tasks.find(item => Number(item.id) === Number(id));
    if (!task) return;

    const name = prompt("Task name:", task.name);
    if (name === null) return;

    const description = prompt("Task description:", task.description);
    if (description === null) return;

    const pay = prompt("Task pay:", task.pay);
    if (pay === null) return;

    const location = prompt("Task location:", task.location);
    if (location === null) return;

    try {
        await apiRequest(`/tasks/${id}`, {
            method: "PUT",
            body: JSON.stringify({
                name,
                description,
                pay: Number(pay),
                location,
                category: task.category
            })
        });

        await loadTasksFromBackend();
        alert("Task updated!");

    } catch (error) {
        alert(error.message);
    }
}

window.editTask = editTask;

// ==========================================
// GLOBAL BUTTON FUNCTIONS
// ==========================================

window.displayTasks = displayTasks;
window.loadTasksFromBackend = loadTasksFromBackend;
window.updateProfile = updateProfile;
window.updateNotifications = updateNotifications;
