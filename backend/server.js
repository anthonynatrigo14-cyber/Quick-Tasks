
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const path = require("path");
const crypto = require("node:crypto");
const db = require("./database");
const DatabaseRateLimitStore = require("./database-rate-limit-store");
const SQLiteSessionStore = require("./sqlite-session-store");
const Stripe = require("stripe");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET;
const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_PROFILE_IMAGE_BYTES = 256 * 1024;
const MAX_MESSAGE_IMAGE_BYTES = 700 * 1024;
const STRIPE_API_VERSION = "2026-12-16.endive";
const stripeSecretKey = String(process.env.STRIPE_SECRET_KEY || "").trim();
if (stripeSecretKey && !/^(sk|rk)_test_/.test(stripeSecretKey)) {
    throw new Error("QuickTasks is configured for Stripe sandbox keys only; live keys are disabled.");
}
const stripe = stripeSecretKey
    ? new Stripe(stripeSecretKey, { apiVersion: STRIPE_API_VERSION })
    : null;
const stripePublishableKey = String(process.env.STRIPE_PUBLISHABLE_KEY || "").trim();
const connectCountry = String(process.env.STRIPE_CONNECT_ACCOUNT_COUNTRY || "").trim().toUpperCase();
const applicationFeeBps = 1000;
const stripeTaskTaxCodes = (() => {
    try {
        const value = JSON.parse(process.env.STRIPE_TASK_TAX_CODES_JSON || "{}");
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
})();
const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    store: new DatabaseRateLimitStore(db),
    handler: (req, res, next, options) =>
        res.status(options.statusCode).json({
            error: "Too many sign-in attempts. Please wait 15 minutes and try again."
        })
});

if (isProduction) app.set("trust proxy", 1);

if (isProduction && !sessionSecret) {
    throw new Error("SESSION_SECRET must be set in production.");
}
if (isProduction && sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must be at least 32 characters in production.");
}

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'self'"],
            formAction: ["'self'", "https://*.stripe.com"],
            scriptSrc: ["'self'", "https://js.stripe.com", "https://connect-js.stripe.com"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", "data:", "blob:", "https://*.stripe.com"],
            connectSrc: ["'self'", "https://api.stripe.com", "https://connect-js.stripe.com", "https://r.stripe.com", "https://errors.stripe.com", "https://*.stripe.com"],
            frameSrc: ["'self'", "https://js.stripe.com", "https://hooks.stripe.com", "https://connect-js.stripe.com", "https://*.stripe.com"]
        }
    }
}));
const stripeWebhookEndpoints = {
    "/api/payments/webhook": { secretName: "STRIPE_WEBHOOK_SECRET", format: "snapshot" },
    "/api/payments/accounts-webhook": { secretName: "STRIPE_ACCOUNTS_WEBHOOK_SECRET", format: "thin" },
    "/api/payments/connect-webhook": { secretName: "STRIPE_CONNECT_WEBHOOK_SECRET", format: "snapshot" }
};

app.post(Object.keys(stripeWebhookEndpoints), express.raw({ type: "application/json" }), async (req, res) => {
    const endpoint = stripeWebhookEndpoints[req.path];
    const signingSecret = process.env[endpoint.secretName];
    if (!stripe || !signingSecret) {
        return res.status(503).send("Stripe webhook is not configured.");
    }
    let event;
    try {
        const rawPayload = req.body;
        const preview = JSON.parse(rawPayload.toString("utf8"));
        const isThinEvent = preview.object === "v2.core.event";
        if ((endpoint.format === "thin") !== isThinEvent) {
            throw new Error(`This endpoint accepts Stripe ${endpoint.format} events only.`);
        }
        event = isThinEvent
            ? stripe.parseEventNotification(rawPayload, req.get("stripe-signature"), signingSecret)
            : stripe.webhooks.constructEvent(rawPayload, req.get("stripe-signature"), signingSecret);
        await db.ready;
    } catch (error) {
        return res.status(400).send(`Webhook Error: ${error.message}`);
    }
    try {
        if (event.type.startsWith("v2.core.account")) {
            const account = await event.fetchRelatedObject();
            await processWebhookOnce(event.id, event.type, async () => saveConnectedAccount(account));
        } else if (event.type === "payment_intent.succeeded" || event.type === "payment_intent.payment_failed") {
            const intent = event.data.object;
            await processWebhookOnce(event.id, event.type, async () => {
                await db.prepare(`UPDATE task_payments SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE stripe_payment_intent_id = ?`)
                    .run(event.type === "payment_intent.succeeded" ? "paid" : "failed", intent.id);
            });
        } else if (event.type === "charge.refunded") {
            const charge = event.data.object;
            await processWebhookOnce(event.id, event.type, async () => {
                await db.prepare(`UPDATE task_payments SET status = ?, transfer_status = CASE WHEN ? = 'refunded' THEN 'refunded' ELSE transfer_status END, refund_amount_cents = ?, updated_at = CURRENT_TIMESTAMP WHERE stripe_payment_intent_id = ?`)
                    .run(charge.refunded ? "refunded" : "pending", charge.refunded ? "refunded" : "pending", Number(charge.amount_refunded || 0),
                        typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id);
            });
        } else if (event.type === "charge.dispute.created") {
            const dispute = event.data.object;
            const charge = typeof dispute.charge === "string"
                ? await stripe.charges.retrieve(dispute.charge)
                : dispute.charge;
            const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
            const payment = await db.prepare(`SELECT stripe_transfer_id, amount_cents, application_fee_cents FROM task_payments WHERE stripe_payment_intent_id = ?`).get(intentId);
            const transferId = payment?.stripe_transfer_id || (typeof charge.transfer === "string" ? charge.transfer : charge.transfer?.id);
            if (transferId) {
                await stripe.transfers.createReversal(transferId, {
                    amount: Math.max(0, Number(payment?.amount_cents || 0) - Number(payment?.application_fee_cents || 0)),
                    metadata: { task_id: String(dispute.metadata?.task_id || ""), dispute_id: dispute.id }
                }, { idempotencyKey: `quicktasks-dispute-reversal-${dispute.id}` });
            }
            await processWebhookOnce(event.id, event.type, async () => {
                await db.prepare(`UPDATE task_payments SET status = 'disputed', dispute_id = ?, stripe_transfer_id = COALESCE(?, stripe_transfer_id), updated_at = CURRENT_TIMESTAMP WHERE stripe_payment_intent_id = ?`)
                    .run(dispute.id, transferId || null, intentId);
            });
        } else if (event.type === "charge.dispute.closed") {
            const dispute = event.data.object;
            await processWebhookOnce(event.id, event.type, async () => {
                if (dispute.status === "won") {
                    const charge = typeof dispute.charge === "string" ? await stripe.charges.retrieve(dispute.charge) : dispute.charge;
                    const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
                    const payment = await db.prepare(`SELECT task_id, connected_account_id, stripe_transfer_id, amount_cents, application_fee_cents FROM task_payments WHERE stripe_payment_intent_id = ?`).get(intentId);
                    const restoredAmount = Number(payment?.amount_cents || 0) - Number(payment?.application_fee_cents || 0);
                    if (payment?.stripe_transfer_id && payment?.connected_account_id && restoredAmount > 0) {
                        const restoredTransfer = await stripe.transfers.create({
                            amount: restoredAmount, currency: "usd", destination: payment.connected_account_id,
                            source_transaction: charge.id, transfer_group: `task_${payment.task_id}`,
                            metadata: { dispute_id: dispute.id, payment_intent_id: intentId }
                        }, { idempotencyKey: `quicktasks-dispute-won-${dispute.id}` });
                        await db.prepare(`UPDATE task_payments SET status = 'paid', stripe_transfer_id = ?, transfer_status = 'released', updated_at = CURRENT_TIMESTAMP WHERE stripe_payment_intent_id = ?`)
                            .run(restoredTransfer.id, intentId);
                    } else if (payment) {
                        await db.prepare(`UPDATE task_payments SET status = 'paid', transfer_status = 'held', updated_at = CURRENT_TIMESTAMP WHERE stripe_payment_intent_id = ?`).run(intentId);
                    }
                }
            });
        } else if (event.type === "payout.failed") {
            const payout = event.data.object;
            const accountId = event.account || (typeof payout.account === "string" ? payout.account : null);
            const linkedAccount = accountId
                ? await db.prepare(`SELECT user_id FROM stripe_connected_accounts WHERE stripe_account_id = ?`).get(accountId)
                : null;
            await processWebhookOnce(event.id, event.type, async () => {
                if (linkedAccount) await db.prepare(`INSERT INTO notifications (user_id, task_id, type, message) VALUES (?, NULL, 'payout_failed', ?)`)
                    .run(linkedAccount.user_id, "Stripe reported a payout problem. Open your Stripe payout setup to review it.");
            });
        } else {
            await processWebhookOnce(event.id, event.type, async () => {});
        }
        res.json({ received: true });
    } catch (error) {
        console.error("Stripe webhook processing error:", error.message);
        res.status(500).json({ error: "Webhook processing failed." });
    }
});
app.use(express.json({ limit: "16kb" }));

// Vercel serves the public directory as static files. This middleware also
// serves the same files during local development.
const frontendDirectory = path.join(__dirname, "..", "public");
app.use(express.static(frontendDirectory));

app.use(async (req, res, next) => {
    try {
        await db.ready;
        next();
    } catch (error) {
        console.error("Database initialization failed:", error.message);
        res.status(503).json({ error: "The database is not ready. Try again shortly." });
    }
});

app.use(session({
    secret:
        sessionSecret || "quick-tasks-local-development-only-secret",

    store: new SQLiteSessionStore(db),
    resave: false,
    saveUninitialized: false,

    cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: isProduction,
        path: "/",
        maxAge: 1000 * 60 * 60 * 24
    }
}));


// ========================================
// HELPERS
// ========================================

async function getTaskById(taskId) {

    return await db.prepare(`
        SELECT
            tasks.id,
            tasks.name,
            tasks.description,
            tasks.category,
            tasks.pay,
            tasks.location,
            tasks.posted_by,
            tasks.accepted_by,
            tasks.status,
            tasks.created_at,
            (SELECT status FROM task_payments WHERE task_id = tasks.id) AS payment_status,
            EXISTS (SELECT 1 FROM stripe_connected_accounts AS payout_account WHERE payout_account.user_id = tasks.accepted_by AND payout_account.recipient_transfer_status = 'active') AS worker_payouts_ready,

            poster.username AS posted_by_username,

            accepted.username AS accepted_by_username

        FROM tasks

        JOIN users AS poster
            ON tasks.posted_by = poster.id

        LEFT JOIN users AS accepted
            ON tasks.accepted_by = accepted.id

        WHERE tasks.id = ?
    `).get(taskId);
}


async function createNotification(
    userId,
    taskId,
    type,
    message
) {

    await db.prepare(`
        INSERT INTO notifications (
            user_id,
            task_id,
            type,
            message
        )
        VALUES (?, ?, ?, ?)
    `).run(
        userId,
        taskId,
        type,
        message
    );
}

function readValidatedImage(req, maxBytes) {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0 || req.body.length > maxBytes) {
        return { error: `Choose an image smaller than ${Math.floor(maxBytes / 1024)} KB.` };
    }

    const declaredType = String(req.get("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
    const bytes = req.body;
    let detectedType = null;

    if (
        bytes.length >= 8 &&
        bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
        detectedType = "image/png";
    } else if (
        bytes.length >= 3 &&
        bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    ) {
        detectedType = "image/jpeg";
    } else if (
        bytes.length >= 12 &&
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP"
    ) {
        detectedType = "image/webp";
    }

    if (!IMAGE_MIME_TYPES.has(declaredType) || declaredType !== detectedType) {
        return { error: "Use a JPEG, PNG, or WebP image." };
    }

    return { mimeType: detectedType, imageData: bytes };
}

async function withTransaction(callback) {
    return db.transaction(callback);
}


// ========================================
// HEALTH
// ========================================

app.get("/api/health", async (req, res) => {

    res.json({
        success: true,
        message: "Quick Tasks backend is running!"
    });

});

app.get("/api/payments/config", (req, res) => {
    res.json({
        success: true,
        stripeEnabled: Boolean(stripe && stripePublishableKey.startsWith("pk_test_") && connectCountry === "US"),
        stripePublishableKey: stripePublishableKey.startsWith("pk_test_") ? stripePublishableKey : null,
        connectCountry,
        applicationFeeBps,
        taxConfigured: Object.keys(stripeTaskTaxCodes).length > 0
    });
});

function appBaseUrl(req) {
    const configured = String(process.env.APP_BASE_URL || "").trim();
    if (configured) {
        const url = new URL(configured);
        if (isProduction && url.protocol !== "https:") throw new Error("APP_BASE_URL must use HTTPS in production.");
        return url.origin;
    }
    if (isProduction) throw new Error("APP_BASE_URL must be set in production.");
    return `${req.protocol}://${req.get("host")}`;
}

function recipientTransferStatus(account) {
    return account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status || "inactive";
}

async function saveConnectedAccount(account) {
    const status = recipientTransferStatus(account);
    await db.prepare(`UPDATE stripe_connected_accounts
        SET recipient_transfer_status = ?, requirements_json = ?, account_version = 'v2', updated_at = CURRENT_TIMESTAMP
        WHERE stripe_account_id = ?`).run(status, JSON.stringify(account.requirements || {}), account.id);
}

async function processWebhookOnce(eventId, eventType, callback) {
    return withTransaction(async () => {
        const inserted = await db.prepare(`INSERT INTO stripe_webhook_events (event_id, event_type) VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING`)
            .run(eventId, eventType);
        if (!Number(inserted.changes)) return false;
        await callback();
        return true;
    });
}

async function fetchV2Account(accountId) {
    return stripe.rawRequest("GET", `/v2/core/accounts/${encodeURIComponent(accountId)}`, {
        include: ["configuration.recipient", "identity", "requirements"]
    });
}

async function ensureConnectedAccount(user, req) {
    let row = await db.prepare(`SELECT stripe_account_id FROM stripe_connected_accounts WHERE user_id = ?`).get(user.id);
    let account;
    if (row) {
        account = await fetchV2Account(row.stripe_account_id);
    } else {
        const origin = appBaseUrl(req);
        account = await stripe.rawRequest("POST", "/v2/core/accounts", {
            contact_email: user.email,
            display_name: user.username,
            identity: {
                country: connectCountry.toLowerCase(),
                business_details: { url: origin }
            },
            dashboard: "express",
            defaults: {
                responsibilities: { fees_collector: "application", losses_collector: "application" }
            },
            configuration: {
                recipient: {
                    capabilities: { stripe_balance: { stripe_transfers: { requested: true } } }
                }
            },
            include: ["configuration.recipient", "identity", "requirements"]
        }, { idempotencyKey: `quicktasks-account-v2-${user.id}` });
        await db.prepare(`INSERT INTO stripe_connected_accounts (user_id, stripe_account_id, recipient_transfer_status, requirements_json, account_version)
            VALUES (?, ?, ?, ?, 'v2')`).run(user.id, account.id, recipientTransferStatus(account), JSON.stringify(account.requirements || {}));
    }
    await saveConnectedAccount(account);
    return account;
}

app.get("/api/payments/status", async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "You must be logged in." });
    const account = await db.prepare(`SELECT recipient_transfer_status, requirements_json FROM stripe_connected_accounts WHERE user_id = ?`).get(req.session.user.id);
    res.json({ success: true, stripeEnabled: Boolean(stripe && stripePublishableKey.startsWith("pk_test_") && connectCountry === "US"),
        connected: Boolean(account), recipientTransferStatus: account?.recipient_transfer_status || "inactive",
        canReceivePayments: account?.recipient_transfer_status === "active" });
});

app.post("/api/payments/connect/session", async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "You must be logged in." });
    if (!stripe || !stripePublishableKey.startsWith("pk_test_") || connectCountry !== "US") {
        return res.status(503).json({ error: "Stripe sandbox Connect is not configured yet." });
    }
    try {
        const account = await ensureConnectedAccount(req.session.user, req);
        const session = await stripe.accountSessions.create({
            account: account.id,
            components: {
                account_onboarding: { enabled: true },
                notification_banner: { enabled: true }
            }
        }, { idempotencyKey: `quicktasks-account-session-${account.id}-${crypto.randomUUID()}` });
        res.json({ clientSecret: session.client_secret });
    } catch (error) {
        console.error("Stripe Connect session error:", error.message);
        res.status(500).json({ error: "Could not open Stripe payout setup." });
    }
});

function normalizedServiceAddress(value) {
    if (!value || typeof value !== "object") return null;
    const address = {
        line1: String(value.line1 || "").trim(),
        line2: String(value.line2 || "").trim(),
        city: String(value.city || "").trim(),
        state: String(value.state || "").trim().toUpperCase(),
        postal_code: String(value.postalCode || value.postal_code || "").trim(),
        country: String(value.country || "US").trim().toUpperCase()
    };
    if (!address.line1 || !address.city || !address.state || !address.postal_code || address.country !== "US") return null;
    return address;
}

function taxCodeForTask(task) {
    const code = stripeTaskTaxCodes[task.category] || stripeTaskTaxCodes.default;
    return typeof code === "string" && /^txcd_[0-9]+$/.test(code) ? code : null;
}

async function assertPlatformTaxReady(address) {
    const settings = await stripe.tax.settings.retrieve();
    if (settings.status !== "active") throw new Error("Stripe Tax settings need an active platform address before task payments can collect tax.");
    const registrations = await stripe.tax.registrations.list({ limit: 100 });
    const active = registrations.data.some(registration => {
        if (registration.status !== "active" || registration.country !== address.country) return false;
        if (address.country === "US") return registration.country_options?.us?.state === address.state;
        return true;
    });
    if (!active) throw new Error(`Stripe has no active tax registration for ${address.state}. Add it after confirming QuickTasks' obligation with your tax advisor.`);
}

app.post("/api/tasks/:id/payment-intent", async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "You must be logged in." });
    if (!stripe || !stripePublishableKey.startsWith("pk_test_")) return res.status(503).json({ error: "Stripe sandbox payments are not configured yet." });
    try {
        const task = await getTaskById(Number(req.params.id));
        if (!task) return res.status(404).json({ error: "Task not found." });
        if (task.posted_by !== req.session.user.id) return res.status(403).json({ error: "Only the task poster can pay." });
        if (task.status !== "Accepted" || !task.accepted_by) return res.status(400).json({ error: "A worker must accept the task before the poster can pay." });
        const connected = await db.prepare(`SELECT stripe_account_id, recipient_transfer_status FROM stripe_connected_accounts WHERE user_id = ?`).get(task.accepted_by);
        if (connected?.recipient_transfer_status !== "active") return res.status(409).json({ error: "The worker needs to finish Stripe payout setup before you can pay." });
        const address = normalizedServiceAddress(req.body?.serviceAddress);
        if (!address) return res.status(400).json({ error: "Enter the full US address where the task is being done so Stripe Tax can calculate the correct tax." });
        const taxCode = taxCodeForTask(task);
        if (!taxCode) return res.status(503).json({ error: `Stripe Tax has no confirmed product tax code for ${task.category}.` });
        await assertPlatformTaxReady(address);
        const amountCents = Math.round(Number(task.pay) * 100);
        if (!Number.isSafeInteger(amountCents) || amountCents < 50) return res.status(400).json({ error: "Task payment must be at least $0.50." });
        const addressHash = crypto.createHash("sha256").update(JSON.stringify(address)).digest("hex");
        let payment = await db.prepare(`SELECT * FROM task_payments WHERE task_id = ?`).get(task.id);
        if (["paid", "refunded", "disputed"].includes(payment?.status)) return res.status(409).json({ error: "This task payment is already settled." });
        if (payment?.status === "pending" && (payment.tax_address_hash !== addressHash || payment.tax_code !== taxCode)) {
            const existing = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id);
            if (existing.status === "succeeded") {
                await db.prepare(`UPDATE task_payments SET status = 'paid', updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`).run(task.id);
                return res.json({ success: true, paid: true });
            }
            if (existing.status === "processing") return res.status(409).json({ error: "Stripe is still processing this payment. Please wait before changing the payment address." });
        }
        if (payment?.status === "pending" && payment.tax_address_hash === addressHash && payment.tax_code === taxCode) {
            const existing = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id);
            if (existing.status === "succeeded") {
                await db.prepare(`UPDATE task_payments SET status = 'paid', updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`).run(task.id);
                return res.json({ success: true, paid: true });
            }
            if (["requires_payment_method", "requires_confirmation", "requires_action"].includes(existing.status) && existing.client_secret) {
                return res.json({ clientSecret: existing.client_secret, taskAmountCents: payment.amount_cents,
                    taxAmountCents: payment.tax_amount_cents, totalAmountCents: payment.total_amount_cents,
                    applicationFeeCents: payment.application_fee_cents });
            }
            if (existing.status === "processing") return res.status(409).json({ error: "Stripe is still processing this payment. Please wait before retrying." });
        }
        let attempt = 0;
        if (!payment) {
            await db.prepare(`INSERT INTO task_payments (task_id, connected_account_id, amount_cents, currency, status) VALUES (?, ?, ?, 'usd', 'creating')`)
                .run(task.id, connected.stripe_account_id, amountCents);
        } else {
            attempt = Number(payment.checkout_attempt || 0) + 1;
            if (payment.stripe_payment_intent_id && payment.status === "pending") {
                await stripe.paymentIntents.cancel(payment.stripe_payment_intent_id,
                    {}, { idempotencyKey: `quicktasks-cancel-${task.id}-${attempt}` });
            }
            await db.prepare(`UPDATE task_payments SET connected_account_id = ?, amount_cents = ?, checkout_attempt = ?, transfer_status = 'held', status = 'creating', updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`)
                .run(connected.stripe_account_id, amountCents, attempt, task.id);
        }
        const taxCalculation = await stripe.tax.calculations.create({
            currency: "usd",
            line_items: [{ amount: amountCents, reference: `task-${task.id}`, tax_code: taxCode, tax_behavior: "exclusive" }],
            customer_details: { address, address_source: "shipping" }
        }, { idempotencyKey: `quicktasks-tax-${task.id}-${attempt}-${addressHash.slice(0, 16)}` });
        const taxCents = Number(taxCalculation.tax_amount_exclusive || 0);
        const totalCents = Number(taxCalculation.amount_total);
        const feeCents = Math.floor(amountCents * applicationFeeBps / 10000);
        if (!Number.isSafeInteger(totalCents) || totalCents < 50 || amountCents - feeCents <= 0) {
            return res.status(400).json({ error: "Stripe calculated an invalid task payment amount." });
        }
        const intent = await stripe.paymentIntents.create({
            amount: totalCents,
            currency: "usd",
            automatic_payment_methods: { enabled: true },
            transfer_group: `task_${task.id}`,
            hooks: { inputs: { tax: { calculation: taxCalculation.id } } },
            metadata: { task_id: String(task.id), payer_id: String(task.posted_by), worker_id: String(task.accepted_by), tax_calculation_id: taxCalculation.id }
        }, { idempotencyKey: `quicktasks-payment-${task.id}-${attempt}-${addressHash.slice(0, 16)}` });
        await db.prepare(`UPDATE task_payments SET stripe_payment_intent_id = ?, stripe_tax_calculation_id = ?, connected_account_id = ?, amount_cents = ?, tax_amount_cents = ?, total_amount_cents = ?, application_fee_cents = ?, tax_code = ?, tax_address_hash = ?, transfer_status = 'held', status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`)
            .run(intent.id, taxCalculation.id, connected.stripe_account_id, amountCents, taxCents, totalCents, feeCents, taxCode, addressHash, task.id);
        res.json({ clientSecret: intent.client_secret, taskAmountCents: amountCents, taxAmountCents: taxCents,
            totalAmountCents: totalCents, applicationFeeCents: feeCents });
    } catch (error) {
        console.error("Stripe PaymentIntent error:", error.message);
        res.status(error.message.includes("Stripe Tax") ? 503 : 500).json({ error: error.message.includes("Stripe Tax")
            ? error.message : "Could not start secure payment. Please try again." });
    }
});

app.post("/api/tasks/:id/approve-payment", async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "You must be logged in." });
    if (!stripe) return res.status(503).json({ error: "Stripe payments are not configured." });
    try {
        const task = await getTaskById(Number(req.params.id));
        if (!task) return res.status(404).json({ error: "Task not found." });
        if (task.posted_by !== req.session.user.id) return res.status(403).json({ error: "Only the task poster can approve the worker payment." });
        if (task.status !== "Completed") return res.status(409).json({ error: "The worker must mark the task complete before you approve payment." });
        const payment = await db.prepare(`SELECT * FROM task_payments WHERE task_id = ?`).get(task.id);
        if (!payment || payment.status !== "paid") return res.status(409).json({ error: "The task payment has not completed successfully." });
        if (payment.stripe_transfer_id || payment.transfer_status === "released") {
            return res.json({ success: true, status: "released" });
        }
        if (payment.transfer_status === "refunded" || payment.transfer_status === "refunding") {
            return res.status(409).json({ error: "This payment is being refunded and cannot be released." });
        }
        if (payment.transfer_status === "held") {
            const claim = await db.prepare(`UPDATE task_payments SET transfer_status = 'releasing', updated_at = CURRENT_TIMESTAMP WHERE task_id = ? AND status = 'paid' AND transfer_status = 'held'`)
                .run(task.id);
            if (claim.changes === 0) return res.status(409).json({ error: "This payment is already being processed. Refresh and try again." });
        }
        const intent = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id, { expand: ["latest_charge"] });
        const charge = intent.latest_charge;
        const chargeId = typeof charge === "string" ? charge : charge?.id;
        if (!chargeId) throw new Error("The successful payment has no associated charge.");
        const transferAmount = Number(payment.amount_cents) - Number(payment.application_fee_cents);
        if (!Number.isSafeInteger(transferAmount) || transferAmount <= 0) throw new Error("The worker transfer amount is invalid.");
        const transferGroup = `task_${task.id}`;
        const priorTransfers = await stripe.transfers.list({
            destination: payment.connected_account_id, transfer_group: transferGroup, limit: 100
        });
        const transfer = priorTransfers.data.find(item => item.metadata?.task_id === String(task.id)) ||
            await stripe.transfers.create({
                amount: transferAmount,
                currency: "usd",
                destination: payment.connected_account_id,
                source_transaction: chargeId,
                transfer_group: transferGroup,
                metadata: { task_id: String(task.id), payment_intent_id: intent.id, release_approved_by: String(req.session.user.id) }
            }, { idempotencyKey: `quicktasks-release-${task.id}` });
        await withTransaction(async () => {
            await db.prepare(`UPDATE task_payments SET stripe_transfer_id = ?, transfer_status = 'released', updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`)
                .run(transfer.id, task.id);
            await createNotification(task.accepted_by, task.id, "payment_released", `The poster approved your completed task. Your Stripe transfer has been initiated.`);
        });
        res.json({ success: true, status: "released", transferId: transfer.id });
    } catch (error) {
        console.error("Stripe worker transfer error:", error.message);
        try {
            await db.prepare(`UPDATE task_payments SET transfer_status = 'held', updated_at = CURRENT_TIMESTAMP WHERE task_id = ? AND transfer_status = 'releasing' AND stripe_transfer_id IS NULL`)
                .run(Number(req.params.id));
        } catch {}
        res.status(500).json({ error: "Could not release the worker payment. The held payment is safe to retry." });
    }
});

app.post("/api/tasks/:id/refund", async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "You must be logged in." });
    if (!stripe) return res.status(503).json({ error: "Stripe sandbox payments are not configured yet." });
    try {
        const task = await getTaskById(Number(req.params.id));
        if (!task) return res.status(404).json({ error: "Task not found." });
        if (task.posted_by !== req.session.user.id) return res.status(403).json({ error: "Only the task poster can refund this payment." });
        const payment = await db.prepare(`SELECT * FROM task_payments WHERE task_id = ?`).get(task.id);
        if (!payment || payment.status !== "paid") return res.status(409).json({ error: "Only a successfully paid task can be refunded." });
        if (payment.stripe_transfer_id || payment.transfer_status === "released") return res.status(409).json({ error: "The worker payment was already released. Contact QuickTasks support for help." });
        const claim = await db.prepare(`UPDATE task_payments SET transfer_status = 'refunding', updated_at = CURRENT_TIMESTAMP WHERE task_id = ? AND status = 'paid' AND transfer_status = 'held'`)
            .run(task.id);
        if (claim.changes === 0) return res.status(409).json({ error: "This payment is already being processed." });
        const refund = await stripe.refunds.create({ payment_intent: payment.stripe_payment_intent_id },
            { idempotencyKey: `quicktasks-refund-${task.id}` });
        await db.prepare(`UPDATE task_payments SET status = ?, transfer_status = ?, refund_amount_cents = ?, updated_at = CURRENT_TIMESTAMP WHERE task_id = ?`)
            .run(refund.status === "succeeded" ? "refunded" : "paid", refund.status === "succeeded" ? "refunded" : "refunding", Number(refund.amount || 0), task.id);
        res.json({ success: true, status: refund.status });
    } catch (error) {
        console.error("Stripe refund error:", error.message);
        try {
            await db.prepare(`UPDATE task_payments SET transfer_status = 'held', updated_at = CURRENT_TIMESTAMP WHERE task_id = ? AND transfer_status = 'refunding' AND status = 'paid'`)
                .run(Number(req.params.id));
        } catch {}
        res.status(500).json({ error: "Could not refund this task payment." });
    }
});


// ========================================
// REGISTER
// ========================================

app.post("/api/auth/register", authRateLimit, async (req, res) => {

    const {
        username,
        fullName,
        email,
        password,
        latitude,
        longitude
    } = req.body;


    if (
        typeof username !== "string" ||
        typeof fullName !== "string" ||
        typeof email !== "string" ||
        typeof password !== "string" ||
        typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    ) {

        return res.status(400).json({
            error:
                "Please provide a username, full name, email, password, and precise location."
        });

    }


    const cleanUsername =
        username.trim();

    const cleanFullName = fullName.trim().replace(/\s+/g, " ");

    const cleanEmail =
        email.trim().toLowerCase();


    if (
        cleanUsername.length < 2 ||
        cleanUsername.length > 20
    ) {

        return res.status(400).json({
            error:
                "Username must be between 2 and 20 characters."
        });

    }

    if (cleanFullName.length < 2 || cleanFullName.length > 100) {
        return res.status(400).json({
            error: "Please enter your full name (2 to 100 characters)."
        });
    }


    if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
            cleanEmail
        )
        || cleanEmail.length > 254
    ) {

        return res.status(400).json({
            error:
                "Please enter a valid email address."
        });

    }


    if (
        password.length < 8 ||
        password.length > 128
    ) {

        return res.status(400).json({
            error:
                "Password must be between 8 and 128 characters."
        });

    }


    const existingUser =
        await db.prepare(`
            SELECT id
            FROM users
            WHERE lower(username) = lower(?)
               OR lower(email) = lower(?)
        `).get(
            cleanUsername,
            cleanEmail
        );


    if (existingUser) {

        return res.status(409).json({
            error:
                "That username or email is already registered."
        });

    }


    try {

        const passwordHash =
            bcrypt.hashSync(
                password,
                12
            );


        const result =
            await db.prepare(`
                INSERT INTO users (
                    username,
                    email,
                    password_hash,
                    full_name,
                    location_latitude,
                    location_longitude
                )
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(
                cleanUsername,
                cleanEmail,
                passwordHash,
                cleanFullName,
                latitude,
                longitude
            );


        const user = {

            id:
                Number(
                    result.lastInsertRowid
                ),

            username:
                cleanUsername,

            email:
                cleanEmail,

            has_location: true

        };


        req.session.regenerate((sessionError) => {
            if (sessionError) {
                return res.status(500).json({
                    error: "Could not start your session."
                });
            }

            req.session.user = user;
            req.session.save((saveError) => {
                if (saveError) {
                    return res.status(500).json({
                        error: "Could not save your session."
                    });
                }

                res.status(201).json({
                    success: true,
                    message: "Account created!",
                    user
                });
            });
        });


    } catch (error) {

        console.error(
            "Registration error:",
            error.message
        );


        if (error.code === "ERR_SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                error: "That username or email is already registered."
            });
        }

        res.status(500).json({ error: "Could not create your account." });

    }

});


// ========================================
// LOGIN
// ========================================

app.post("/api/auth/login", authRateLimit, async (req, res) => {

    const {
        email,
        password
    } = req.body;


    if (
        typeof email !== "string" ||
        typeof password !== "string"
    ) {

        return res.status(400).json({
            error:
                "Please enter your email and password."
        });

    }


    const user =
        await db.prepare(`
            SELECT
                id,
                username,
                email,
                password_hash,
                location_latitude IS NOT NULL AS has_location

            FROM users

            WHERE lower(email) = lower(?)
        `).get(
            email.trim()
        );


    if (
        !user ||
        !bcrypt.compareSync(
            password,
            user.password_hash
        )
    ) {

        return res.status(401).json({
            error:
                "Incorrect email or password."
        });

    }


    req.session.regenerate(
        (error) => {

            if (error) {

                return res.status(500).json({
                    error:
                        "Could not start your session."
                });

            }


            req.session.user = {

                id:
                    user.id,

                username:
                    user.username,

                email:
                    user.email,

                has_location:
                    Boolean(user.has_location)

            };


            req.session.save((saveError) => {
                if (saveError) {
                    return res.status(500).json({ error: "Could not save your session." });
                }

                res.json({
                    success: true,
                    message: "Logged in!",
                    user: req.session.user
                });
            });

        }
    );

});


// ========================================
// CURRENT USER
// ========================================

app.get("/api/auth/me", async (req, res) => {

    if (!req.session.user) {

        return res.status(401).json({
            authenticated: false
        });

    }


    const user = await db.prepare(`
        SELECT id, username, email,
            (location_latitude IS NOT NULL AND location_longitude IS NOT NULL) AS has_location
        FROM users WHERE id = ?
    `).get(req.session.user.id);

    if (!user) {
        return res.status(401).json({ authenticated: false });
    }

    res.json({

        authenticated: true,

        user

    });

});


// ========================================
// LOGOUT
// ========================================

app.post("/api/auth/logout", async (req, res) => {

    req.session.destroy(
        (error) => {

            if (error) {

                return res.status(500).json({
                    error:
                        "Could not log out."
                });

            }


            res.clearCookie(
                "connect.sid"
            );


            res.json({

                success: true,

                message:
                    "Logged out."

            });

        }
    );

});


// ========================================
// CREATE TASK
// ========================================

app.post("/api/tasks", async (req, res) => {

    if (!req.session.user) {

        return res.status(401).json({
            error:
                "You must be logged in to post a task."
        });

    }


    const {
        name,
        description,
        pay,
        location,
        category,
        latitude,
        longitude
    } = req.body;


    if (
        typeof name !== "string" ||
        typeof description !== "string" ||
        typeof location !== "string" ||
        (category !== undefined && typeof category !== "string")
    ) {

        return res.status(400).json({
            error:
                "Please provide all required task information."
        });

    }


    if (
        name.trim() === "" ||
        description.trim() === "" ||
        location.trim() === "" ||
        name.trim().length > 100 ||
        description.trim().length > 2000 ||
        location.trim().length > 100 ||
        (category && category.trim().length > 30)
    ) {

        return res.status(400).json({
            error:
                "Please fill in all task fields."
        });

    }


    if (
        typeof pay !== "number" ||
        !Number.isFinite(pay) ||
        pay <= 0 ||
        pay > 100000 ||
        Math.abs(pay * 100 - Math.round(pay * 100)) > 0.0000001
    ) {

        return res.status(400).json({
            error:
                "Please enter a valid payment amount."
        });

    }

    const suppliedTaskLocation = latitude !== undefined || longitude !== undefined;
    if (suppliedTaskLocation && (
        typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    )) {
        return res.status(400).json({ error: "Choose a valid precise location for this task." });
    }


    try {

        const savedLocation = suppliedTaskLocation
            ? null
            : await db.prepare(`SELECT location_latitude, location_longitude FROM users WHERE id = ?`)
                .get(req.session.user.id);
        const taskLatitude = suppliedTaskLocation ? latitude : savedLocation?.location_latitude;
        const taskLongitude = suppliedTaskLocation ? longitude : savedLocation?.location_longitude;
        if (taskLatitude === null || taskLatitude === undefined || taskLongitude === null || taskLongitude === undefined) {
            return res.status(400).json({ error: "Share your precise location before posting a task." });
        }

        const result =
            await db.prepare(`
                INSERT INTO tasks (
                    name,
                    description,
                    category,
                    pay,
                    location,
                    location_latitude,
                    location_longitude,
                    posted_by
                )

                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(

                name.trim(),

                description.trim(),

                category ||
                    "Other",

                Math.round(pay * 100) / 100,

                location.trim(),

                taskLatitude,

                taskLongitude,

                req.session.user.id

            );


        const task =
            await getTaskById(
                Number(
                    result.lastInsertRowid
                )
            );


        res.status(201).json({

            success: true,

            message:
                "Task posted!",

            task

        });


    } catch (error) {

        console.error(
            "Create task error:",
            error.message
        );


        res.status(500).json({
            error:
                "Could not create task."
        });

    }

});


// ========================================
// GET ALL TASKS
// ========================================

app.get("/api/tasks", async (req, res) => {

    try {

        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 30);
        const requestedSort = String(req.query.sort || "nearby");
        const sort = ["nearby", "newest", "highest", "lowest"].includes(requestedSort)
            ? requestedSort
            : "nearby";

        if (!Number.isSafeInteger(page) || page < 1 ||
            !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
            !Number.isSafeInteger((page - 1) * limit)) {
            return res.status(400).json({
                error: "Page must be a positive integer and limit must be between 1 and 100."
            });
        }

        const totalRow = await db.prepare(
            "SELECT COUNT(*) AS total FROM tasks"
        ).get();
        const total = Number(totalRow.total);
        const offset = (page - 1) * limit;
        const viewerLocation = req.session.user
            ? await db.prepare(`SELECT location_latitude, location_longitude FROM users WHERE id = ?`)
                .get(req.session.user.id)
            : null;
        const hasViewerLocation = viewerLocation?.location_latitude !== null &&
            viewerLocation?.location_latitude !== undefined &&
            viewerLocation?.location_longitude !== null &&
            viewerLocation?.location_longitude !== undefined &&
            Number.isFinite(Number(viewerLocation.location_latitude)) &&
            Number.isFinite(Number(viewerLocation.location_longitude));
        let distanceSelect = "NULL AS distance_miles";
        const queryArgs = [];
        if (hasViewerLocation) {
            const haversine = `(
                POWER(SIN(RADIANS(tasks.location_latitude - ?) / 2), 2) +
                COS(RADIANS(?)) * COS(RADIANS(tasks.location_latitude)) *
                POWER(SIN(RADIANS(tasks.location_longitude - ?) / 2), 2)
            )`;
            distanceSelect = `CASE
                WHEN tasks.location_latitude IS NULL OR tasks.location_longitude IS NULL THEN NULL
                ELSE 7917.5226 * ASIN(SQRT(CASE WHEN ${haversine} > 1 THEN 1 ELSE ${haversine} END))
            END AS distance_miles`;
            const lat = Number(viewerLocation.location_latitude);
            const lon = Number(viewerLocation.location_longitude);
            queryArgs.push(lat, lat, lon, lat, lat, lon);
        }
        let orderBy = "tasks.created_at DESC, tasks.id DESC";
        if (sort === "nearby" && hasViewerLocation) {
            orderBy = "distance_miles ASC NULLS LAST, tasks.created_at DESC, tasks.id DESC";
        } else if (sort === "highest") {
            orderBy = "tasks.pay DESC, tasks.created_at DESC, tasks.id DESC";
        } else if (sort === "lowest") {
            orderBy = "tasks.pay ASC, tasks.created_at DESC, tasks.id DESC";
        }

        const tasks =
            await db.prepare(`
                SELECT
                    tasks.id,
                    tasks.name,
                    tasks.description,
                    tasks.category,
                    tasks.pay,
                    tasks.location,
                    tasks.posted_by,
                    tasks.accepted_by,
                    tasks.status,
                    tasks.created_at,
                    ${distanceSelect},
                    (SELECT status FROM task_payments WHERE task_id = tasks.id) AS payment_status,
                    (SELECT stripe_transfer_id FROM task_payments WHERE task_id = tasks.id) AS payment_transfer_id,
                    (SELECT transfer_status FROM task_payments WHERE task_id = tasks.id) AS payment_transfer_status,
                    EXISTS (SELECT 1 FROM stripe_connected_accounts AS payout_account WHERE payout_account.user_id = tasks.accepted_by AND payout_account.recipient_transfer_status = 'active') AS worker_payouts_ready,

                    poster.username
                        AS posted_by_username,

                    accepted.username
                        AS accepted_by_username

                FROM tasks

                JOIN users AS poster
                    ON tasks.posted_by = poster.id

                LEFT JOIN users AS accepted
                    ON tasks.accepted_by = accepted.id

                ORDER BY ${orderBy}
                LIMIT ? OFFSET ?
            `).all(...queryArgs, limit, offset);


        res.json({

            success: true,

            tasks,
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit),
                hasMore: offset + tasks.length < total
            }

        });


    } catch (error) {

        console.error(
            "Get tasks error:",
            error.message
        );


        res.status(500).json({
            error:
                "Could not load tasks."
        });

    }

});


// ========================================
// ACCEPT TASK
// ========================================

app.put(
    "/api/tasks/:id/accept",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in to accept a task."
            });

        }


        const taskId =
            Number(req.params.id);

        const userId =
            req.session.user.id;


        if (!Number.isInteger(taskId)) {

            return res.status(400).json({
                error:
                    "Invalid task ID."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    taskId
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.posted_by ===
                userId
            ) {

                return res.status(400).json({
                    error:
                        "You cannot accept your own task."
                });

            }


            if (
                task.accepted_by !== null ||
                task.status !== "Available"
            ) {

                return res.status(400).json({
                    error:
                        "This task has already been accepted."
                });

            }


            const updatedTask = await withTransaction(async () => {
                const update = await db.prepare(`
                    UPDATE tasks
                    SET accepted_by = ?, status = 'Accepted'
                    WHERE id = ?
                      AND accepted_by IS NULL
                      AND status = 'Available'
                `).run(userId, taskId);

                if (update.changes === 0) return null;

                await createNotification(
                    task.posted_by,
                    taskId,
                    "task_accepted",
                    `${req.session.user.username} accepted your task "${task.name}".`
                );

                return await getTaskById(taskId);
            });

            if (!updatedTask) {
                return res.status(409).json({
                    error: "This task was accepted by someone else."
                });
            }


            res.json({

                success: true,

                message:
                    "Task accepted!",

                task:
                    updatedTask

            });

        } catch (error) {

            console.error(
                "Accept task error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not accept task."
            });

        }

    }
);


// ========================================
// COMPLETE TASK
// ========================================

app.put(
    "/api/tasks/:id/complete",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in to complete a task."
            });

        }


        const taskId =
            Number(req.params.id);

        const userId =
            req.session.user.id;


        if (!Number.isInteger(taskId)) {

            return res.status(400).json({
                error:
                    "Invalid task ID."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    taskId
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.accepted_by ===
                null
            ) {

                return res.status(400).json({
                    error:
                        "This task has not been accepted yet."
                });

            }

            if (
                task.accepted_by !==
                userId
            ) {

                return res.status(403).json({
                    error:
                        "Only the person who accepted this task can complete it."
                });

            }

            const payment = await db.prepare(`SELECT status FROM task_payments WHERE task_id = ?`).get(taskId);
            if (payment?.status !== "paid") {
                return res.status(409).json({ error: "The poster must pay before work can be marked complete." });
            }


            if (
                task.status ===
                "Completed"
            ) {

                return res.status(400).json({
                    error:
                        "This task is already completed."
                });

            }


            const updatedTask = await withTransaction(async () => {
                const update = await db.prepare(`
                    UPDATE tasks
                    SET status = 'Completed'
                    WHERE id = ?
                      AND accepted_by = ?
                      AND status = 'Accepted'
                `).run(taskId, userId);

                if (update.changes === 0) return null;

                await createNotification(
                    task.posted_by,
                    taskId,
                    "task_completed",
                    `${req.session.user.username} completed your task "${task.name}".`
                );

                return await getTaskById(taskId);
            });

            if (!updatedTask) {
                return res.status(409).json({
                    error: "This task has already changed. Reload and try again."
                });
            }


            res.json({

                success: true,

                message:
                    "Task completed!",

                task:
                    updatedTask

            });

        } catch (error) {

            console.error(
                "Complete task error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not complete task."
            });

        }

    }
);


// ========================================
// EDIT TASK
// ========================================

app.put(
    "/api/tasks/:id",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in to edit a task."
            });

        }


        const taskId =
            Number(req.params.id);

        const userId =
            req.session.user.id;


        const {
            name,
            description,
            pay,
            location,
            category
        } = req.body;


        if (!Number.isInteger(taskId)) {

            return res.status(400).json({
                error:
                    "Invalid task ID."
            });

        }


        if (
            typeof name !== "string" ||
            typeof description !== "string" ||
        typeof location !== "string" ||
        (category !== undefined && typeof category !== "string")
        ) {

            return res.status(400).json({
                error:
                    "Please provide all required task information."
            });

        }


        if (
            name.trim() === "" ||
            description.trim() === "" ||
        location.trim() === "" ||
        name.trim().length > 100 ||
        description.trim().length > 2000 ||
        location.trim().length > 100 ||
        (category && category.trim().length > 30)
        ) {

            return res.status(400).json({
                error:
                    "Please fill in all task fields."
            });

        }


        if (
            typeof pay !== "number" ||
            !Number.isFinite(pay) ||
        pay <= 0 ||
        pay > 100000 ||
        Math.abs(pay * 100 - Math.round(pay * 100)) > 0.0000001
        ) {

            return res.status(400).json({
                error:
                    "Please enter a valid payment amount."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    taskId
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.posted_by !==
                userId
            ) {

                return res.status(403).json({
                    error:
                        "You can only edit your own tasks."
                });

            }


            if (
                task.accepted_by !==
                null
            ) {

                return res.status(400).json({
                    error:
                        "You cannot edit a task that has already been accepted."
                });

            }


            await db.prepare(`
                UPDATE tasks

                SET
                    name = ?,
                    description = ?,
                    category = ?,
                    pay = ?,
                    location = ?

                WHERE id = ?
            `).run(

                name.trim(),

                description.trim(),

                category ||
                    "Other",

                Math.round(pay * 100) / 100,

                location.trim(),

                taskId

            );


            const updatedTask =
                await getTaskById(
                    taskId
                );


            res.json({

                success: true,

                message:
                    "Task updated!",

                task:
                    updatedTask

            });

        } catch (error) {

            console.error(
                "Edit task error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not edit task."
            });

        }

    }
);


// ========================================
// DELETE TASK
// ========================================

app.delete(
    "/api/tasks/:id",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in to delete a task."
            });

        }


        const taskId =
            Number(req.params.id);

        const userId =
            req.session.user.id;


        if (!Number.isInteger(taskId)) {

            return res.status(400).json({
                error:
                    "Invalid task ID."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    taskId
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.posted_by !==
                userId
            ) {

                return res.status(403).json({
                    error:
                        "You can only delete your own tasks."
                });

            }


            if (
                task.accepted_by !==
                null
            ) {

                return res.status(400).json({
                    error:
                        "You cannot delete a task that has already been accepted."
                });

            }


            await db.prepare(`
                DELETE FROM tasks
                WHERE id = ?
            `).run(
                taskId
            );


            res.json({

                success: true,

                message:
                    "Task deleted!"

            });

        } catch (error) {

            console.error(
                "Delete task error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not delete task."
            });

        }

    }
);


// ========================================
// UPDATE PRECISE LOCATION
// ========================================

app.put("/api/users/location", async (req, res) => {
    if (!req.session.user) {
        return res.status(401).json({ error: "You must be logged in to update your location." });
    }

    const { latitude, longitude } = req.body;
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return res.status(400).json({ error: "Please share a valid precise location." });
    }

    try {
        await db.prepare(`
            UPDATE users
            SET location_latitude = ?, location_longitude = ?
            WHERE id = ?
        `).run(latitude, longitude, req.session.user.id);
        req.session.user.has_location = true;
        res.json({ success: true, has_location: true });
    } catch (error) {
        console.error("Update location error:", error.message);
        res.status(500).json({ error: "Could not update your precise location." });
    }
});


// ========================================
// UPDATE USER PROFILE
// ========================================

app.put(
    "/api/users/profile",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in to update your profile."
            });

        }


        const {
            bio
        } = req.body;

        const userId =
            req.session.user.id;


        if (
            typeof bio !== "string"
        ) {

            return res.status(400).json({
                error:
                    "Invalid bio."
            });

        }


        if (
            bio.length > 500
        ) {

            return res.status(400).json({
                error:
                    "Bio must be 500 characters or less."
            });

        }


        try {

            await db.prepare(`
                UPDATE users

                SET bio = ?

                WHERE id = ?
            `).run(

                bio.trim(),

                userId

            );


            const user =
                await db.prepare(`
                    SELECT
                        id,
                        username,
                        email,
                        full_name,
                        bio,
                        created_at,
                        (users.location_latitude IS NOT NULL AND users.location_longitude IS NOT NULL) AS has_location,
                        user_profile_images.updated_at AS avatar_updated_at,
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

                    LEFT JOIN user_profile_images
                        ON user_profile_images.user_id = users.id

                    WHERE id = ?
                `).get(
                    userId
                );


            res.json({

                success: true,

                message:
                    "Profile updated!",

                user

            });

        } catch (error) {

            console.error(
                "Update profile error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not update profile."
            });

        }

    }
);


// ========================================
// GET CURRENT USER PROFILE
// ========================================

app.get(
    "/api/users/profile",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        try {

            const user =
                await db.prepare(`
                    SELECT
                        id,
                        username,
                        email,
                        full_name,
                        bio,
                        created_at,
                        (users.location_latitude IS NOT NULL AND users.location_longitude IS NOT NULL) AS has_location,
                        user_profile_images.updated_at AS avatar_updated_at,
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

                    LEFT JOIN user_profile_images
                        ON user_profile_images.user_id = users.id

                    WHERE id = ?
                `).get(
                    req.session.user.id
                );


            if (!user) {

                return res.status(404).json({
                    error:
                        "User not found."
                });

            }


            res.json({

                success: true,

                user

            });

        } catch (error) {

            console.error(
                "Get profile error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not load profile."
            });

        }

    }
);


// ========================================
// PROFILE PHOTO UPLOAD AND DELIVERY
// ========================================

app.put(
    "/api/users/profile/avatar",
    express.raw({ type: [...IMAGE_MIME_TYPES], limit: "256kb" }),
    async (req, res) => {
        if (!req.session.user) {
            return res.status(401).json({ error: "You must be logged in to update your profile photo." });
        }

        const image = readValidatedImage(req, MAX_PROFILE_IMAGE_BYTES);
        if (image.error) return res.status(400).json({ error: image.error });

        try {
            await db.prepare(`
                INSERT INTO user_profile_images (user_id, mime_type, image_data)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    mime_type = excluded.mime_type,
                    image_data = excluded.image_data,
                    updated_at = CURRENT_TIMESTAMP
            `).run(req.session.user.id, image.mimeType, image.imageData);

            const result = await db.prepare(`
                SELECT updated_at AS avatar_updated_at
                FROM user_profile_images
                WHERE user_id = ?
            `).get(req.session.user.id);

            res.json({ success: true, avatar_updated_at: result?.avatar_updated_at || null });
        } catch (error) {
            console.error("Profile photo upload error:", error.message);
            res.status(500).json({ error: "Could not save your profile photo." });
        }
    }
);

app.delete("/api/users/profile/avatar", async (req, res) => {
    if (!req.session.user) {
        return res.status(401).json({ error: "You must be logged in to update your profile photo." });
    }

    try {
        await db.prepare("DELETE FROM user_profile_images WHERE user_id = ?")
            .run(req.session.user.id);
        res.json({ success: true });
    } catch (error) {
        console.error("Profile photo removal error:", error.message);
        res.status(500).json({ error: "Could not remove your profile photo." });
    }
});

app.get("/api/users/:username/avatar", async (req, res) => {
    try {
        const image = await db.prepare(`
            SELECT user_profile_images.mime_type, user_profile_images.image_data
            FROM user_profile_images
            JOIN users ON users.id = user_profile_images.user_id
            WHERE lower(users.username) = lower(?)
        `).get(req.params.username);

        if (!image) return res.status(404).end();

        res.set("Content-Type", image.mime_type);
        res.set("X-Content-Type-Options", "nosniff");
        res.set("Cache-Control", "no-store");
        res.end(Buffer.from(image.image_data));
    } catch (error) {
        console.error("Profile photo read error:", error.message);
        res.status(500).json({ error: "Could not load profile photo." });
    }
});


// ========================================
// GET PUBLIC USER PROFILE
// ========================================

app.get(
    "/api/users/:username",
    async (req, res) => {

        try {

            const user =
                await db.prepare(`
                    SELECT
                        id,
                        username,
                        bio,
                        created_at,
                        user_profile_images.updated_at AS avatar_updated_at,
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

                    LEFT JOIN user_profile_images
                        ON user_profile_images.user_id = users.id

                    WHERE lower(username) = lower(?)
                `).get(
                    req.params.username
                );


            if (!user) {

                return res.status(404).json({
                    error:
                        "User not found."
                });

            }


            res.json({

                success: true,

                user

            });

        } catch (error) {

            console.error(
                "Get public profile error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not load user profile."
            });

        }

    }
);


// ========================================
// SEND MESSAGE
// ========================================

app.post(
    "/api/messages",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        const {
            taskId,
            message
        } = req.body;


        const senderId =
            req.session.user.id;


        if (
            !Number.isInteger(
                Number(taskId)
            ) ||
            typeof message !== "string" ||
            message.trim() === "" ||
            message.trim().length > 500
        ) {

            return res.status(400).json({
                error:
                    "Invalid message."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    Number(taskId)
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.posted_by !==
                senderId &&

                task.accepted_by !==
                senderId
            ) {

                return res.status(403).json({
                    error:
                        "You are not part of this task."
                });

            }


            if (
                task.accepted_by ===
                null
            ) {

                return res.status(400).json({
                    error:
                        "This task has not been accepted yet."
                });

            }


            const result =
                await db.prepare(`
                    INSERT INTO messages (
                        task_id,
                        sender_id,
                        message
                    )

                    VALUES (?, ?, ?)
                `).run(

                    Number(taskId),

                    senderId,

                    message.trim()

                );


            const newMessage =
                await db.prepare(`
                    SELECT
                        messages.id,
                        messages.task_id,
                        messages.sender_id,

                        users.username
                            AS sender_username,

                        messages.message,
                        messages.created_at,
                        CASE
                            WHEN message_images.message_id IS NULL THEN 0
                            ELSE 1
                        END AS has_image

                    FROM messages

                    JOIN users
                        ON messages.sender_id =
                           users.id

                    LEFT JOIN message_images
                        ON message_images.message_id = messages.id

                    WHERE messages.id = ?
                `).get(
                    Number(
                        result.lastInsertRowid
                    )
                );


            const recipientId =
                task.posted_by === senderId
                    ? task.accepted_by
                    : task.posted_by;


            await createNotification(
                recipientId,
                Number(taskId),
                "message",
                `${req.session.user.username} sent you a message about "${task.name}".`
            );


            res.status(201).json({

                success: true,

                message:
                    newMessage

            });

        } catch (error) {

            console.error(
                "Send message error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not send message."
            });

        }

    }
);


// ========================================
// SEND A PHOTO MESSAGE
// ========================================

app.post(
    "/api/messages/:taskId/image",
    express.raw({ type: [...IMAGE_MIME_TYPES], limit: "700kb" }),
    async (req, res) => {
        if (!req.session.user) {
            return res.status(401).json({ error: "You must be logged in." });
        }

        const taskId = Number(req.params.taskId);
        if (!Number.isSafeInteger(taskId) || taskId < 1) {
            return res.status(400).json({ error: "Invalid task ID." });
        }

        const image = readValidatedImage(req, MAX_MESSAGE_IMAGE_BYTES);
        if (image.error) return res.status(400).json({ error: image.error });

        const senderId = req.session.user.id;

        try {
            const task = await db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
            if (!task) return res.status(404).json({ error: "Task not found." });
            if (task.posted_by !== senderId && task.accepted_by !== senderId) {
                return res.status(403).json({ error: "You are not part of this task." });
            }
            if (task.accepted_by === null) {
                return res.status(400).json({ error: "This task has not been accepted yet." });
            }

            const messageId = await db.transaction(async () => {
                const inserted = await db.prepare(`
                    INSERT INTO messages (task_id, sender_id, message)
                    VALUES (?, ?, 'Photo')
                `).run(taskId, senderId);
                const id = Number(inserted.lastInsertRowid);
                await db.prepare(`
                    INSERT INTO message_images (message_id, mime_type, image_data)
                    VALUES (?, ?, ?)
                `).run(id, image.mimeType, image.imageData);
                return id;
            });

            const newMessage = await db.prepare(`
                SELECT
                    messages.id,
                    messages.task_id,
                    messages.sender_id,
                    users.username AS sender_username,
                    messages.message,
                    messages.created_at,
                    1 AS has_image
                FROM messages
                JOIN users ON users.id = messages.sender_id
                WHERE messages.id = ?
            `).get(messageId);

            const recipientId = task.posted_by === senderId
                ? task.accepted_by
                : task.posted_by;
            await createNotification(
                recipientId,
                taskId,
                "message",
                `${req.session.user.username} sent you a photo about "${task.name}".`
            );

            res.status(201).json({ success: true, message: newMessage });
        } catch (error) {
            console.error("Send photo message error:", error.message);
            res.status(500).json({ error: "Could not send photo." });
        }
    }
);


// ========================================
// GET USER CONVERSATIONS
// ========================================

app.get("/api/conversations", async (req, res) => {
    if (!req.session.user) {
        return res.status(401).json({ error: "You must be logged in." });
    }

    const userId = req.session.user.id;

    try {
        const conversations = await db.prepare(`
            SELECT
                tasks.id AS task_id,
                tasks.name AS task_name,
                tasks.status AS task_status,
                CASE
                    WHEN tasks.posted_by = ? THEN tasks.accepted_by
                    ELSE tasks.posted_by
                END AS other_user_id,
                CASE
                    WHEN tasks.posted_by = ? THEN task_worker.username
                    ELSE task_owner.username
                END AS other_username,
                latest_message.id AS latest_message_id,
                latest_message.sender_id AS latest_sender_id,
                latest_sender.username AS latest_sender_username,
                latest_message.message AS latest_message,
                latest_message.created_at AS latest_message_at,
                CASE WHEN latest_image.message_id IS NULL THEN 0 ELSE 1 END AS latest_has_image,
                (
                    SELECT COUNT(*)
                    FROM messages AS thread_messages
                    WHERE thread_messages.task_id = tasks.id
                ) AS message_count
            FROM tasks
            JOIN users AS task_owner
                ON task_owner.id = tasks.posted_by
            JOIN users AS task_worker
                ON task_worker.id = tasks.accepted_by
            JOIN messages AS latest_message
                ON latest_message.id = (
                    SELECT MAX(thread_latest.id)
                    FROM messages AS thread_latest
                    WHERE thread_latest.task_id = tasks.id
                )
            JOIN users AS latest_sender
                ON latest_sender.id = latest_message.sender_id
            LEFT JOIN message_images AS latest_image
                ON latest_image.message_id = latest_message.id
            WHERE (tasks.posted_by = ? OR tasks.accepted_by = ?)
              AND tasks.accepted_by IS NOT NULL
            ORDER BY latest_message.id DESC
        `).all(userId, userId, userId, userId);

        res.json({ success: true, conversations });
    } catch (error) {
        console.error("Get conversations error:", error.message);
        res.status(500).json({ error: "Could not load conversations." });
    }
});


// ========================================
// GET TASK MESSAGES
// ========================================

app.get(
    "/api/messages/:taskId",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        const taskId =
            Number(req.params.taskId);

        const userId =
            req.session.user.id;
        const rawAfterId = req.query.after;
        let afterId = 0;

        if (rawAfterId !== undefined) {
            const parsedAfterId =
                typeof rawAfterId === "string"
                    ? Number(rawAfterId)
                    : Number.NaN;

            if (
                !Number.isSafeInteger(parsedAfterId) ||
                parsedAfterId < 0
            ) {
                return res.status(400).json({
                    error: "Invalid message cursor."
                });
            }

            afterId = parsedAfterId;
        }


        if (
            !Number.isInteger(taskId)
        ) {

            return res.status(400).json({
                error:
                    "Invalid task ID."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    taskId
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.posted_by !==
                userId &&

                task.accepted_by !==
                userId
            ) {

                return res.status(403).json({
                    error:
                        "You are not part of this task."
                });

            }


            const messages =
                await db.prepare(`
                    SELECT
                        messages.id,
                        messages.task_id,
                        messages.sender_id,

                        users.username
                            AS sender_username,

                        messages.message,
                        messages.created_at,
                        CASE
                            WHEN message_images.message_id IS NULL THEN 0
                            ELSE 1
                        END AS has_image

                    FROM messages

                    JOIN users
                        ON messages.sender_id =
                           users.id

                    LEFT JOIN message_images
                        ON message_images.message_id = messages.id

                    WHERE messages.task_id = ?
                      AND messages.id > ?

                    ORDER BY
                        messages.id ASC
                `).all(
                    taskId,
                    afterId
                );


            res.json({

                success: true,

                messages

            });

        } catch (error) {

            console.error(
                "Get messages error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not load messages."
            });

        }

    }
);


// ========================================
// GET A PHOTO MESSAGE IMAGE
// ========================================

app.get("/api/messages/:taskId/:messageId/image", async (req, res) => {
    if (!req.session.user) {
        return res.status(401).json({ error: "You must be logged in." });
    }

    const taskId = Number(req.params.taskId);
    const messageId = Number(req.params.messageId);
    if (
        !Number.isSafeInteger(taskId) || taskId < 1 ||
        !Number.isSafeInteger(messageId) || messageId < 1
    ) {
        return res.status(400).json({ error: "Invalid image address." });
    }

    try {
        const image = await db.prepare(`
            SELECT message_images.mime_type, message_images.image_data
            FROM message_images
            JOIN messages ON messages.id = message_images.message_id
            JOIN tasks ON tasks.id = messages.task_id
            WHERE messages.id = ?
              AND messages.task_id = ?
              AND (tasks.posted_by = ? OR tasks.accepted_by = ?)
        `).get(messageId, taskId, req.session.user.id, req.session.user.id);

        if (!image) return res.status(404).end();

        res.set("Content-Type", image.mime_type);
        res.set("X-Content-Type-Options", "nosniff");
        res.set("Cache-Control", "private, no-store");
        res.end(Buffer.from(image.image_data));
    } catch (error) {
        console.error("Photo message read error:", error.message);
        res.status(500).json({ error: "Could not load photo." });
    }
});


// ========================================
// GET NOTIFICATIONS
// ========================================

app.get(
    "/api/notifications",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        try {

            const notifications =
                await db.prepare(`
                    SELECT
                        id,
                        user_id,
                        task_id,
                        type,
                        message,
                        is_read,
                        created_at

                    FROM notifications

                    WHERE user_id = ?

                    ORDER BY
                        created_at DESC
                `).all(
                    req.session.user.id
                );


            res.json({

                success: true,

                notifications

            });

        } catch (error) {

            console.error(
                "Get notifications error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not load notifications."
            });

        }

    }
);


// ========================================
// MARK NOTIFICATION READ
// ========================================

app.put(
    "/api/notifications/:id/read",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        const notificationId =
            Number(req.params.id);


        if (
            !Number.isInteger(
                notificationId
            )
        ) {

            return res.status(400).json({
                error:
                    "Invalid notification ID."
            });

        }


        try {

            const result =
                await db.prepare(`
                    UPDATE notifications

                    SET is_read = 1

                    WHERE id = ?
                    AND user_id = ?
                `).run(

                    notificationId,

                    req.session.user.id

                );


            if (
                result.changes === 0
            ) {

                return res.status(404).json({
                    error:
                        "Notification not found."
                });

            }


            res.json({

                success: true

            });

        } catch (error) {

            console.error(
                "Mark notification error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not update notification."
            });

        }

    }
);


// ========================================
// CREATE RATING
// ========================================

app.post(
    "/api/ratings",
    async (req, res) => {

        if (!req.session.user) {

            return res.status(401).json({
                error:
                    "You must be logged in."
            });

        }


        const {
            taskId,
            ratedUserId,
            rating,
            comment
        } = req.body;


        const raterId =
            req.session.user.id;


        if (
            !Number.isInteger(
                Number(taskId)
            ) ||

            !Number.isInteger(
                Number(ratedUserId)
            ) ||

            !Number.isInteger(
                Number(rating)
            )
        ) {

            return res.status(400).json({
                error:
                    "Invalid rating information."
            });

        }


        if (
            Number(rating) < 1 ||
            Number(rating) > 5 ||
            (comment !== undefined && typeof comment !== "string") ||
            (typeof comment === "string" && comment.trim().length > 500)
        ) {

            return res.status(400).json({
                error:
                    "Rating must be between 1 and 5."
            });

        }


        try {

            const task =
                await db.prepare(`
                    SELECT *
                    FROM tasks
                    WHERE id = ?
                `).get(
                    Number(taskId)
                );


            if (!task) {

                return res.status(404).json({
                    error:
                        "Task not found."
                });

            }


            if (
                task.status !==
                "Completed"
            ) {

                return res.status(400).json({
                    error:
                        "You can only rate completed tasks."
                });

            }


            if (
                task.posted_by !==
                raterId &&

                task.accepted_by !==
                raterId
            ) {

                return res.status(403).json({
                    error:
                        "You are not part of this task."
                });

            }


            if (
                Number(ratedUserId) ===
                raterId
            ) {

                return res.status(400).json({
                    error:
                        "You cannot rate yourself."
                });

            }


            if (
                Number(ratedUserId) !==
                task.posted_by &&

                Number(ratedUserId) !==
                task.accepted_by
            ) {

                return res.status(400).json({
                    error:
                        "Invalid user for this task."
                });

            }


            const existing =
                await db.prepare(`
                    SELECT id
                    FROM ratings

                    WHERE task_id = ?
                    AND rater_id = ?
                `).get(

                    Number(taskId),

                    raterId

                );


            if (existing) {

                return res.status(400).json({
                    error:
                        "You have already rated this task."
                });

            }


            const result =
                await db.prepare(`
                    INSERT INTO ratings (
                        task_id,
                        rater_id,
                        rated_user_id,
                        rating,
                        comment
                    )

                    VALUES (?, ?, ?, ?, ?)
                `).run(

                    Number(taskId),

                    raterId,

                    Number(ratedUserId),

                    Number(rating),

                    typeof comment === "string"
                        ? comment.trim()
                        : ""

                );


            const newRating =
                await db.prepare(`
                    SELECT
                        ratings.id,
                        ratings.task_id,
                        ratings.rater_id,

                        rater.username
                            AS rater_username,

                        ratings.rated_user_id,

                        rated.username
                            AS rated_username,

                        ratings.rating,
                        ratings.comment,
                        ratings.created_at

                    FROM ratings

                    JOIN users AS rater
                        ON ratings.rater_id =
                           rater.id

                    JOIN users AS rated
                        ON ratings.rated_user_id =
                           rated.id

                    WHERE ratings.id = ?
                `).get(
                    Number(
                        result.lastInsertRowid
                    )
                );


            await createNotification(
                Number(ratedUserId),
                Number(taskId),
                "rating",
                `${req.session.user.username} rated you ${rating} stars for "${task.name}".`
            );


            res.status(201).json({

                success: true,

                rating:
                    newRating

            });

        } catch (error) {

            console.error(
                "Create rating error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not create rating."
            });

        }

    }
);


// ========================================
// GET USER RATINGS
// ========================================

app.get(
    "/api/ratings/user/:userId",
    async (req, res) => {

        const userId =
            Number(req.params.userId);


        if (
            !Number.isInteger(userId)
        ) {

            return res.status(400).json({
                error:
                    "Invalid user ID."
            });

        }


        try {

            const ratings =
                await db.prepare(`
                    SELECT
                        ratings.id,
                        ratings.task_id,
                        ratings.rater_id,

                        rater.username
                            AS rater_username,

                        ratings.rated_user_id,

                        rated.username
                            AS rated_username,

                        ratings.rating,
                        ratings.comment,
                        ratings.created_at

                    FROM ratings

                    JOIN users AS rater
                        ON ratings.rater_id =
                           rater.id

                    JOIN users AS rated
                        ON ratings.rated_user_id =
                           rated.id

                    WHERE ratings.rated_user_id = ?

                    ORDER BY
                        ratings.created_at DESC
                `).all(
                    userId
                );


            res.json({

                success: true,

                ratings

            });

        } catch (error) {

            console.error(
                "Get ratings error:",
                error.message
            );


            res.status(500).json({
                error:
                    "Could not load ratings."
            });

        }

    }
);


// ========================================
// START SERVER
// ========================================

app.use("/api", (req, res) => {
    res.status(404).json({ error: "API route not found." });
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error("Unhandled request error:", error.message);
    res.status(500).json({ error: "Unexpected server error. Please try again." });
});

app.locals.db = db;

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Quick Tasks is running at http://localhost:${PORT}`);
    });
}

module.exports = app;

