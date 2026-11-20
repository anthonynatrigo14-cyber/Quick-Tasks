const { createHmac } = require("node:crypto");

class DatabaseRateLimitStore {
    constructor(db) {
        this.db = db;
        this.windowMs = 15 * 60 * 1000;
        this.pepper =
            process.env.SESSION_SECRET ||
            "quick-tasks-local-development-only-secret";
        this.callsSinceCleanup = 0;
    }

    init(options) {
        this.windowMs = options.windowMs || this.windowMs;
    }

    hashKey(key) {
        return createHmac("sha256", this.pepper).update(String(key)).digest("hex");
    }

    async increment(key) {
        const now = Date.now();
        const hashedKey = this.hashKey(key);
        const row = await this.db.prepare([
            "INSERT INTO auth_rate_limits (rate_key, hits, reset_at) VALUES (?, 1, ?)",
            "ON CONFLICT(rate_key) DO UPDATE SET",
            "hits = CASE WHEN auth_rate_limits.reset_at <= ? THEN 1 ELSE auth_rate_limits.hits + 1 END,",
            "reset_at = CASE WHEN auth_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE auth_rate_limits.reset_at END",
            "RETURNING hits, reset_at"
        ].join(" ")).get(hashedKey, now + this.windowMs, now, now);

        this.callsSinceCleanup += 1;
        if (this.callsSinceCleanup >= 100) {
            this.callsSinceCleanup = 0;
            await this.db.prepare(
                "DELETE FROM auth_rate_limits WHERE reset_at <= ?"
            ).run(now);
        }

        return {
            totalHits: Number(row.hits),
            resetTime: new Date(Number(row.reset_at))
        };
    }

    async decrement(key) {
        await this.db.prepare([
            "UPDATE auth_rate_limits",
            "SET hits = max(0, hits - 1)",
            "WHERE rate_key = ?"
        ].join(" ")).run(this.hashKey(key));
    }

    async resetKey(key) {
        await this.db.prepare(
            "DELETE FROM auth_rate_limits WHERE rate_key = ?"
        ).run(this.hashKey(key));
    }

    async resetAll() {
        await this.db.prepare("DELETE FROM auth_rate_limits").run();
    }
}

module.exports = DatabaseRateLimitStore;
