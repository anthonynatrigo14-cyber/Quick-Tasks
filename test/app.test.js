const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const DatabaseRateLimitStore = require("../backend/database-rate-limit-store");

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "quicktasks-test-"));
process.env.QUICKTASKS_DB_PATH = path.join(tempDirectory, "test.db");

const app = require("../backend/server");
let server;
let origin;

async function startServer() {
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
}

async function stopServer() {
    if (!server) return;
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
    server = null;
}

class BrowserSession {
    constructor() {
        this.cookie = "";
    }

    async request(route, options = {}) {
        const headers = new Headers(options.headers || {});
        if (options.body !== undefined) {
            headers.set("content-type", "application/json");
            options.body = JSON.stringify(options.body);
        }
        if (this.cookie) headers.set("cookie", this.cookie);

        const response = await fetch(`${origin}${route}`, { ...options, headers });
        const setCookie = response.headers.getSetCookie?.()[0];
        if (setCookie) this.cookie = setCookie.split(";", 1)[0];

        const data = await response.json().catch(() => ({}));
        return { response, data };
    }

    async register(username) {
        return this.request("/api/auth/register", {
            method: "POST",
            body: {
                username,
                email: `${username}@example.test`,
                password: "a-long-test-password"
            }
        });
    }
}

before(startServer);

after(async () => {
    await stopServer();
    app.locals.db.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
});

test("main account and marketplace flows work with isolated SQLite data", async () => {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Quick Tasks/);
    assert.equal((await fetch(`${origin}/backend/quicktasks.db`)).status, 404);

    const poster = new BrowserSession();
    const workerOne = new BrowserSession();
    const workerTwo = new BrowserSession();

    const posterResult = await poster.register("TaskPoster");
    const workerOneResult = await workerOne.register("WorkerOne");
    const workerTwoResult = await workerTwo.register("WorkerTwo");
    assert.equal(posterResult.response.status, 201);
    assert.equal(workerOneResult.response.status, 201);
    assert.equal(workerTwoResult.response.status, 201);

    const profile = await poster.request("/api/auth/me");
    assert.equal(profile.data.user.username, "TaskPoster");

    const created = await poster.request("/api/tasks", {
        method: "POST",
        body: {
            name: "Carry boxes",
            description: "Help move a few boxes upstairs.",
            category: "Moving",
            pay: 25.29,
            location: "Main Street"
        }
    });
    assert.equal(created.response.status, 201);
    let task = created.data.task;
    assert.equal(task.pay, 25.29);

    const taskPage = await poster.request("/api/tasks?page=1&limit=1");
    assert.equal(taskPage.response.status, 200);
    assert.equal(taskPage.data.pagination.total, 1);
    assert.equal(taskPage.data.pagination.hasMore, false);
    const invalidTaskPage = await poster.request("/api/tasks?page=0");
    assert.equal(invalidTaskPage.response.status, 400);

    const edited = await poster.request(`/api/tasks/${task.id}`, {
        method: "PUT",
        body: {
            name: "Carry boxes",
            description: "Help move a few boxes upstairs.",
            category: "Moving",
            pay: 25.29,
            location: "Main Street"
        }
    });
    assert.equal(edited.response.status, 200);
    task = edited.data.task;

    assert.throws(() => app.locals.db.prepare(`
        INSERT INTO tasks (name, description, pay, location, posted_by)
        VALUES ('Invalid amount', 'Must be rejected', 0, 'Main Street', ?)
    `).run(posterResult.data.user.id), /Invalid task data/);

    app.locals.db.exec("PRAGMA foreign_keys = OFF");
    assert.throws(() => app.locals.db.prepare(`
        INSERT INTO tasks (name, description, pay, location, posted_by)
        VALUES ('Unknown user', 'Must be rejected', 5, 'Main Street', 99999)
    `).run(), /Invalid task user/);
    app.locals.db.exec("PRAGMA foreign_keys = ON");

    const claims = await Promise.all([
        workerOne.request(`/api/tasks/${task.id}/accept`, { method: "PUT" }),
        workerTwo.request(`/api/tasks/${task.id}/accept`, { method: "PUT" })
    ]);
    assert.equal(claims.filter(item => item.response.status === 200).length, 1);
    assert.equal(claims.filter(item => [400, 409].includes(item.response.status)).length, 1);
    const worker = claims[0].response.status === 200 ? workerOne : workerTwo;
    const workerResult = claims[0].response.status === 200 ? workerOneResult : workerTwoResult;

    const notices = await poster.request("/api/notifications");
    assert.equal(notices.data.notifications.length, 1);
    const markedRead = await poster.request(
        `/api/notifications/${notices.data.notifications[0].id}/read`,
        { method: "PUT" }
    );
    assert.equal(markedRead.response.status, 200);

    const posterCannotComplete = await poster.request(`/api/tasks/${task.id}/complete`, {
        method: "PUT"
    });
    assert.equal(posterCannotComplete.response.status, 403);

    const sent = await worker.request("/api/messages", {
        method: "POST",
        body: { taskId: task.id, message: "I have arrived." }
    });
    assert.equal(sent.response.status, 201);
    const messages = await poster.request(`/api/messages/${task.id}`);
    assert.equal(messages.data.messages.length, 1);
    assert.equal(messages.data.messages[0].message, "I have arrived.");

    const completed = await worker.request(`/api/tasks/${task.id}/complete`, {
        method: "PUT"
    });
    assert.equal(completed.response.status, 200);
    assert.equal(completed.data.task.status, "Completed");

    const posterRating = await poster.request("/api/ratings", {
        method: "POST",
        body: {
            taskId: task.id,
            ratedUserId: workerResult.data.user.id,
            rating: 5
        }
    });
    const workerRating = await worker.request("/api/ratings", {
        method: "POST",
        body: {
            taskId: task.id,
            ratedUserId: posterResult.data.user.id,
            rating: 4
        }
    });
    assert.equal(posterRating.response.status, 201);
    assert.equal(workerRating.response.status, 201);
    assert.throws(() => app.locals.db.prepare(`
        INSERT INTO ratings (task_id, rater_id, rated_user_id, rating)
        VALUES (?, ?, ?, 6)
    `).run(task.id, workerResult.data.user.id, posterResult.data.user.id), /Invalid rating/);

    const ownProfile = await poster.request("/api/users/profile");
    assert.equal(ownProfile.data.user.posted_count, 1);
    assert.equal(ownProfile.data.user.completed_count, 1);
    assert.equal(ownProfile.data.user.average_rating, 4);
    const publicProfile = await poster.request(
        `/api/users/${workerResult.data.user.username}`
    );
    assert.equal(publicProfile.data.user.completed_count, 1);
    assert.equal(publicProfile.data.user.average_rating, 5);

    const duplicateName = await poster.register("taskposter");
    assert.equal(duplicateName.response.status, 409);

    await stopServer();
    await startServer();
    const stillLoggedIn = await poster.request("/api/auth/me");
    assert.equal(stillLoggedIn.response.status, 200);
    assert.equal(stillLoggedIn.data.user.username, "TaskPoster");
});

test("authentication rate limits are shared across app instances and expire", async () => {
    const storeOne = new DatabaseRateLimitStore(app.locals.db);
    const storeTwo = new DatabaseRateLimitStore(app.locals.db);
    storeOne.init({ windowMs: 25 });
    storeTwo.init({ windowMs: 25 });

    const first = await storeOne.increment("shared-store-test-key");
    const second = await storeTwo.increment("shared-store-test-key");

    assert.equal(first.totalHits, 1);
    assert.equal(second.totalHits, 2);

    await new Promise(resolve => setTimeout(resolve, 35));
    const afterWindow = await storeTwo.increment("shared-store-test-key");
    assert.equal(afterWindow.totalHits, 1);
});
