
// ==========================================
// QUICK TASKS - MAIN APP
// Section 1: Setup, accounts, and tasks
// ==========================================

const API = "/api";

let currentUser = null;
let tasks = [];
let taskPage = 0;
let hasMoreTasks = false;
const taskPageSize = 30;
let activeConversation = null;
let ratingTaskId = null;
let currentView = "all";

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

// ==========================================
// ACCOUNT REGISTRATION
// ==========================================

const createAccountButton = getElement("createaccount");

if (createAccountButton) {
    createAccountButton.addEventListener("click", createAccount);
}

async function createAccount() {
    const username = getElement("username")?.value.trim();
    const email = getElement("email")?.value.trim();
    const password = getElement("password")?.value;

    if (!username || !email || !password) {
        showMessage("message", "Please fill in every field.");
        return;
    }

    try {
        await apiRequest("/auth/register", {
            method: "POST",
            body: JSON.stringify({ username, email, password })
        });

        window.location.href = "index.html";
    } catch (error) {
        showMessage("message", error.message);
    }
}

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

// ==========================================
// APP STARTUP AND LOGIN CHECK
// ==========================================

async function initializeApp() {
    const isMainPage = !!getElement("tasks");

    if (!isMainPage) return;

    try {
        const result = await apiRequest("/auth/me");
        currentUser = result.user || result;

        const welcome = getElement("welcomeMessage");
        if (welcome) {
            welcome.textContent = `Welcome, ${currentUser.username}!`;
        }

        await loadTasksFromBackend();
        await updateProfile();
        await updateNotifications();

    } catch (error) {
        console.error("Session check failed:", error);
        window.location.href = "login.html";
    }
}

document.addEventListener("DOMContentLoaded", initializeApp);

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
    if (isOwner && task.status === "Available") {
        addButton("Edit", "editButton", () => editTask(task.id));
        addButton("Delete", "deleteButton", () => deleteTask(task.id));
    }

    card.append(heading, status, poster, location, category, description, buttons);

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
            getElement("profileAvatar").textContent =
                username.charAt(0).toUpperCase();
        }

        updateTaskCounts();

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

async function openProfileModal(username) {
    try {
        const result = await apiRequest(
            `/users/${encodeURIComponent(username)}`
        );

        const user = result.user || result;

        if (getElement("viewProfileAvatar")) {
            getElement("viewProfileAvatar").textContent =
                (user.username || "?").charAt(0).toUpperCase();
        }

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

        if (getElement("profileModal")) {
            getElement("profileModal").classList.remove("hidden");
        }

    } catch (error) {
        alert(error.message);
    }
}

window.openProfileModal = openProfileModal;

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
    activeConversation = taskId;

    const task = tasks.find(item => Number(item.id) === Number(taskId));

    if (getElement("currentConversation")) {
        getElement("currentConversation").textContent =
            task ? `Conversation: ${task.name}` : "Conversation";
    }

    if (getElement("messages")) {
        getElement("messages").innerHTML = "<p>Loading messages...</p>";
    }

    if (getElement("conversationPanel")) {
        getElement("conversationPanel").classList.remove("hidden");
    }

    await loadMessages();
}

window.openConversation = openConversation;

async function loadMessages() {
    if (!activeConversation) return;

    try {
        const result = await apiRequest(
            `/messages/${activeConversation}`
        );

        const messages = Array.isArray(result)
            ? result
            : (result.messages || []);

        const container = getElement("messages");
        if (!container) return;

        container.innerHTML = "";

        if (messages.length === 0) {
            container.innerHTML = "<p>No messages yet. Start the conversation!</p>";
            return;
        }

        messages.forEach(message => {
            const item = document.createElement("div");
            item.className = "message";

            const sender =
                message.sender_username ||
                message.username ||
                "User";

            item.innerHTML = `
                <strong>${escapeHTML(sender)}</strong>
                <p>${escapeHTML(message.message || message.content || "")}</p>
            `;

            container.appendChild(item);
        });

        container.scrollTop = container.scrollHeight;

    } catch (error) {
        console.error("Message loading error:", error);
        if (getElement("messages")) {
            getElement("messages").textContent = error.message;
        }
    }
}

async function sendMessage() {
    const input = getElement("messageInput");
    const message = input?.value.trim();

    if (!message || !activeConversation) return;

    try {
        await apiRequest("/messages", {
            method: "POST",
            body: JSON.stringify({
                taskId: activeConversation,
                message
            })
        });

        input.value = "";
        await loadMessages();

    } catch (error) {
        alert(error.message);
    }
}

window.sendMessage = sendMessage;

function handleMessageKey(event) {
    if (event.key === "Enter") {
        event.preventDefault();
        sendMessage();
    }
}

window.handleMessageKey = handleMessageKey;

function closeConversation() {
    activeConversation = null;

    if (getElement("conversationPanel")) {
        getElement("conversationPanel").classList.add("hidden");
    }
}

window.closeConversation = closeConversation;

if (getElement("closeConversationButton")) {
    getElement("closeConversationButton").addEventListener(
        "click",
        closeConversation
    );
}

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
            count.style.display = unread.length ? "inline-block" : "none";
        }

        if (!list) return;

        list.innerHTML = "";

        if (notifications.length === 0) {
            list.innerHTML = "<p>No notifications yet.</p>";
            return;
        }

        notifications.forEach(notification => {
            const item = document.createElement("div");
            item.className = "notificationItem";
            item.tabIndex = notification.is_read ? -1 : 0;
            if (!notification.is_read) {
                item.classList.add("unread");
                item.setAttribute("role", "button");
                item.setAttribute("aria-label", "Mark notification as read");
                item.addEventListener("click", () => markNotificationRead(notification.id));
                item.addEventListener("keydown", event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        markNotificationRead(notification.id);
                    }
                });
            }

            item.textContent =
                notification.message || "You have a notification.";

            list.appendChild(item);
        });

    } catch (error) {
        console.error("Notification loading error:", error);
    }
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

    if (opening) {
        await updateNotifications();
    }
}

window.toggleNotifications = toggleNotifications;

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
