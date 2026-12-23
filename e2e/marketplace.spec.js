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
    const locationContext = { geolocation: { latitude: 40.7128, longitude: -74.006 }, permissions: ["geolocation"] };
    const ownerContext = await browser.newContext(locationContext);
    const workerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, ...locationContext });
    const owner = await ownerContext.newPage();
    const worker = await workerContext.newPage();
    const testPhoto = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
    );

    try {
        await owner.goto(`${origin}/login.html`);
        await owner.getByLabel("Username").fill(`Owner${stamp}`);
        await owner.getByLabel("Full name").fill("Owner Example");
        await owner.getByLabel("Email address").fill(`owner-${stamp}@example.test`);
        await owner.getByLabel("Password", { exact: true }).first().fill("neighbor-helper-password");
        await owner.getByLabel("Confirm password").fill("neighbor-helper-password");
        await owner.getByRole("button", { name: "Continue" }).click();
        await expect(owner.locator("#profileCreationForm")).toBeVisible();
        await owner.locator("#signupBio").fill("A friendly neighbor nearby.");
        await owner.locator("#signupProfilePicture").setInputFiles({
            name: "signup-profile.png",
            mimeType: "image/png",
            buffer: testPhoto
        });
        await expect(owner.locator("#signupPhotoPreview img")).toBeVisible();
        await owner.getByRole("button", { name: "Share my precise location" }).click();
        await owner.getByRole("button", { name: "Use my location" }).click();
        await owner.getByRole("button", { name: "Finish creating account" }).click();
        await expect(owner.getByRole("heading", { name: "Your account is ready" })).toBeVisible();
        await owner.getByRole("button", { name: "Start using Quick Tasks" }).click();
        await expect(owner).toHaveURL(/index\.html$/);
        await expect(owner.getByText(`Welcome, Owner${stamp}!`)).toBeVisible();

        await expect(owner.locator("#headerProfileAvatar img")).toBeVisible();
        await owner.getByRole("button", { name: "View or change your profile" }).click();
        await expect(owner.locator("#viewProfileUsername")).toHaveText(`Owner${stamp}`);
        await expect(owner.locator("#viewProfileBio")).toHaveText("A friendly neighbor nearby.");
        await owner.locator("#profilePictureInput").setInputFiles({
            name: "profile.png",
            mimeType: "image/png",
            buffer: testPhoto
        });
        await expect(owner.locator("#headerProfileAvatar img")).toBeVisible();
        await expect(owner.locator("#viewProfileAvatar img")).toBeVisible();
        await owner.locator("#modalProfileBio").fill("A friendly neighbor nearby.");
        await owner.locator("#saveMyProfileButton").click();
        await expect(owner.locator("#viewProfileBio")).toHaveText("A friendly neighbor nearby.");
        await owner.locator("#profileModal .modalClose").click();

        await owner.getByLabel("Task name").fill(taskName);
        await owner.getByLabel("Task description").fill("Please water the porch plants while I am away.");
        await owner.getByLabel("Amount you will pay in dollars").fill("18.50");
        await owner.getByLabel("Task location").fill("Maple Street");
        await owner.getByLabel("Task category").selectOption("Yard Work");
        owner.once("dialog", dialog => dialog.accept());
        await owner.getByRole("button", { name: "Post Task" }).click();
        await expect(owner.getByRole("heading", { name: taskName })).toBeVisible();
        const postedTaskCard = owner.locator(".task").filter({
            has: owner.getByRole("heading", { name: taskName })
        });
        const postedAt = postedTaskCard.locator("time.taskPostedAt");
        await expect(postedAt).toBeVisible();
        await expect(postedAt).toContainText("Posted");
        expect(await postedAt.getAttribute("datetime")).toMatch(/T.*Z$/);

        await worker.goto(`${origin}/login.html`);
        await worker.getByLabel("Username").fill(`Worker${stamp}`);
        await worker.getByLabel("Full name").fill("Worker Example");
        await worker.getByLabel("Email address").fill(`worker-${stamp}@example.test`);
        await worker.getByLabel("Password", { exact: true }).first().fill("neighbor-helper-password");
        await worker.getByLabel("Confirm password").fill("neighbor-helper-password");
        await worker.getByRole("button", { name: "Continue" }).click();
        await expect(worker.locator("#profileCreationForm")).toBeVisible();
        await worker.getByRole("button", { name: "Share my precise location" }).click();
        await worker.getByRole("button", { name: "Use my location" }).click();
        await worker.getByRole("button", { name: "Skip photo and bio" }).click();
        await expect(worker.getByRole("heading", { name: "Your account is ready" })).toBeVisible();
        await worker.getByRole("button", { name: "Start using Quick Tasks" }).click();
        await expect(worker).toHaveURL(/index\.html$/);
        await worker.getByLabel("Search tasks").fill(taskName);
        const acceptButton = worker.getByRole("button", { name: "Accept Task" });
        await acceptButton.scrollIntoViewIfNeeded();
        await acceptButton.evaluate(button => button.click());
        await expect(worker.getByRole("button", { name: "Mark Complete" })).toBeVisible();

        await worker.getByRole("button", { name: "Inbox" }).click();
        await expect(worker.getByRole("heading", { name: "No conversations yet" })).toBeVisible();
        await worker.getByRole("button", { name: "Browse tasks" }).click();

        await owner.reload();
        await owner.getByLabel("Search tasks").fill(taskName);
        await owner.getByRole("button", { name: "Message", exact: true }).evaluate(button => button.click());
        await worker.getByRole("button", { name: "Message", exact: true }).evaluate(button => button.click());

        await owner.getByLabel("Type a message...").fill("I will leave the watering can by the door.");
        await owner.getByRole("button", { name: "Send", exact: true }).click();
        await expect(owner.getByText("I will leave the watering can by the door.")).toBeVisible();
        await expect(worker.getByText("I will leave the watering can by the door."))
            .toBeVisible({ timeout: 6000 });

        await worker.getByRole("button", { name: "Close conversation" }).click();
        await worker.getByRole("button", { name: "Inbox" }).click();
        const workerThread = worker.getByRole("button", { name: new RegExp(taskName) });
        await expect(workerThread).toBeVisible();
        await expect(workerThread.getByText("I will leave the watering can by the door.")).toBeVisible();
        await workerThread.click();

        await worker.getByLabel("Type a message...").fill("Thanks, I will take care of them.");
        await worker.getByRole("button", { name: "Send", exact: true }).click();
        await expect(owner.getByText("Thanks, I will take care of them."))
            .toBeVisible({ timeout: 6000 });

        await worker.locator("#messageImageInput").setInputFiles({
            name: "shared-photo.png",
            mimeType: "image/png",
            buffer: testPhoto
        });
        await expect(worker.locator("#messages .messageImage")).toBeVisible({ timeout: 6000 });
        await expect(owner.locator("#messages .messageImage")).toBeVisible({ timeout: 6000 });

        await owner.getByRole("button", { name: "Inbox" }).click();
        const ownerThread = owner.getByRole("button", { name: new RegExp(taskName) });
        await expect(ownerThread).toBeVisible();
        await expect(ownerThread.getByText("Photo attachment")).toBeVisible();

        await worker.getByRole("button", { name: "Close conversation" }).click();
        await worker.getByRole("button", { name: "Tasks" }).click();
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

        await worker.getByRole("button", { name: "Logout" }).click();
        await expect(worker).toHaveURL(/login\.html$/);
        await worker.goto(`${origin}/index.html`);
        await expect(worker).toHaveURL(/login\.html$/);
    } finally {
        await ownerContext.close();
        await workerContext.close();
    }
});
