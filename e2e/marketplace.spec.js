const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "quicktasks-e2e-"));
process.env.NODE_ENV = "test";
process.env.QUICKTASKS_DB_PATH = path.join(tempDirectory, "test.db");
const app = require("../backend/server");
let server;
let origin;

test.beforeAll(async () => {
    await app.locals.db.ready;
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise((resolve, reject) =>
            server.close(error => error ? reject(error) : resolve())
        );
    }
    app.locals.db.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
});

test("neighbors can post, accept, message, complete, and rate a task on mobile", async ({ browser }) => {
    test.setTimeout(45_000);
    const stamp = Date.now().toString(36);
    const taskName = `Porch plant help ${stamp}`;
    const ownerContext = await browser.newContext();
    const workerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const owner = await ownerContext.newPage();
    const worker = await workerContext.newPage();

    try {
        await owner.goto(`${origin}/login.html`);
        await owner.getByLabel("Username").fill(`Owner${stamp}`);
        await owner.getByLabel("Email", { exact: true }).first().fill(`owner-${stamp}@example.test`);
        await owner.getByLabel("Password", { exact: true }).first().fill("neighbor-helper-password");
        await owner.getByRole("button", { name: "Create Account" }).click();
        await expect(owner).toHaveURL(/index\.html$/);
        await expect(owner.getByText(`Welcome, Owner${stamp}!`)).toBeVisible();

        await owner.getByLabel("Task name").fill(taskName);
        await owner.getByLabel("Task description").fill("Please water the porch plants while I am away.");
        await owner.getByLabel("Amount you will pay in dollars").fill("18.50");
        await owner.getByLabel("Task location").fill("Maple Street");
        await owner.getByLabel("Task category").selectOption("Yard Work");
        owner.once("dialog", dialog => dialog.accept());
        await owner.getByRole("button", { name: "Post Task" }).click();
        await expect(owner.getByRole("heading", { name: taskName })).toBeVisible();

        await worker.goto(`${origin}/login.html`);
        await worker.getByLabel("Username").fill(`Worker${stamp}`);
        await worker.getByLabel("Email", { exact: true }).first().fill(`worker-${stamp}@example.test`);
        await worker.getByLabel("Password", { exact: true }).first().fill("neighbor-helper-password");
        await worker.getByRole("button", { name: "Create Account" }).click();
        await expect(worker).toHaveURL(/index\.html$/);
        await worker.getByLabel("Search tasks").fill(taskName);
        const acceptButton = worker.getByRole("button", { name: "Accept Task" });
        await acceptButton.scrollIntoViewIfNeeded();
        await acceptButton.evaluate(button => button.click());
        await expect(worker.getByRole("button", { name: "Mark Complete" })).toBeVisible();

        await owner.reload();
        await owner.getByLabel("Search tasks").fill(taskName);
        await owner.getByRole("button", { name: "Message", exact: true }).evaluate(button => button.click());
        await owner.getByLabel("Type a message...").fill("I will leave the watering can by the door.");
        await owner.getByLabel("Type a message...").press("Enter");
        await expect(owner.getByText("I will leave the watering can by the door.")).toBeVisible();

        await worker.getByRole("button", { name: "Message", exact: true }).evaluate(button => button.click());
        await expect(worker.getByText("I will leave the watering can by the door.")).toBeVisible();
        await worker.getByRole("button", { name: "Close" }).click();
        worker.once("dialog", dialog => dialog.accept());
        await worker.getByRole("button", { name: "Mark Complete" }).evaluate(button => button.click());
        await expect(worker.locator("#tasks .taskStatus.statusCompleted")).toHaveText("Completed");

        await owner.reload();
        await owner.getByLabel("Search tasks").fill(taskName);
        await owner.getByRole("button", { name: "Rate User" }).evaluate(button => button.click());
        owner.once("dialog", dialog => dialog.accept());
        await owner.locator('[onclick="submitRating(5)"]').evaluate(button => button.click());
        await expect(owner.locator("#ratingModal")).toBeHidden();

        const hasNoHorizontalOverflow = await worker.evaluate(() =>
            document.documentElement.scrollWidth <= document.documentElement.clientWidth
        );
        expect(hasNoHorizontalOverflow).toBe(true);
    } finally {
        await ownerContext.close();
        await workerContext.close();
    }
});
