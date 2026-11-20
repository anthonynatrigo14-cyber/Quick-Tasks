const session = require("express-session");

class SQLiteSessionStore extends session.Store {
    constructor(db) {
        super();
        this.db = db;
        this.select = db.prepare(
            "SELECT data, expires_at FROM sessions WHERE session_id = ?"
        );
        this.upsert = db.prepare(`
            INSERT INTO sessions (session_id, data, expires_at)
            VALUES (?, ?, ?)
            ON CONFLICT(session_id) DO UPDATE SET
                data = excluded.data,
                expires_at = excluded.expires_at
        `);
        this.remove = db.prepare(
            "DELETE FROM sessions WHERE session_id = ?"
        );
        this.updateExpiry = db.prepare(
            "UPDATE sessions SET expires_at = ? WHERE session_id = ?"
        );
        this.expiryCleanup = db.ready.then(() =>
            db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now())
        ).catch(error => {
            this.initializationError = error;
        });
    }

    get(sessionId, callback) {
        this.expiryCleanup.then(async () => {
            if (this.initializationError) throw this.initializationError;
            const row = await this.select.get(sessionId);
            if (!row) return callback(null, null);

            if (row.expires_at <= Date.now()) {
                await this.remove.run(sessionId);
                return callback(null, null);
            }

            callback(null, JSON.parse(row.data));
        }).catch(error => {
            callback(error);
        });
    }

    set(sessionId, value, callback = () => {}) {
        this.expiryCleanup.then(() => {
            if (this.initializationError) throw this.initializationError;
            return this.upsert.run(
                sessionId,
                JSON.stringify(value),
                getExpiry(value)
            );
        }).then(() => callback(null)).catch(error => {
            callback(error);
        });
    }

    touch(sessionId, value, callback = () => {}) {
        this.expiryCleanup.then(() => {
            if (this.initializationError) throw this.initializationError;
            return this.updateExpiry.run(getExpiry(value), sessionId);
        }).then(() => callback(null)).catch(error => {
            callback(error);
        });
    }

    destroy(sessionId, callback = () => {}) {
        this.expiryCleanup.then(() => {
            if (this.initializationError) throw this.initializationError;
            return this.remove.run(sessionId);
        })
            .then(() => callback(null)).catch(error => {
            callback(error);
        });
    }
}

function getExpiry(value) {
    const expires = value.cookie?.expires;
    if (expires) return new Date(expires).getTime();

    const maxAge = Number(value.cookie?.maxAge);
    return Date.now() + (Number.isFinite(maxAge) ? maxAge : 86400000);
}

module.exports = SQLiteSessionStore;
