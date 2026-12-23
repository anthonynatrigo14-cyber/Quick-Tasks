const DatabaseAdapter = require("./database-adapter");

const db = new DatabaseAdapter();

const schema = `
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL DEFAULT '',
        location_latitude REAL,
        location_longitude REAL,
        bio TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT DEFAULT 'Other',
        pay REAL NOT NULL,
        location TEXT NOT NULL,
        location_latitude REAL,
        location_longitude REAL,
        posted_by INTEGER NOT NULL,
        accepted_by INTEGER,
        status TEXT NOT NULL DEFAULT 'Available',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (posted_by) REFERENCES users(id),
        FOREIGN KEY (accepted_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        sender_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (task_id) REFERENCES tasks(id),
        FOREIGN KEY (sender_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS user_profile_images (
        user_id INTEGER PRIMARY KEY,
        mime_type TEXT NOT NULL,
        image_data BLOB NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS message_images (
        message_id INTEGER PRIMARY KEY,
        mime_type TEXT NOT NULL,
        image_data BLOB NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        task_id INTEGER,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (task_id) REFERENCES tasks(id)
    );

    CREATE TABLE IF NOT EXISTS ratings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        rater_id INTEGER NOT NULL,
        rated_user_id INTEGER NOT NULL,
        rating INTEGER NOT NULL,
        comment TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (task_id) REFERENCES tasks(id),
        FOREIGN KEY (rater_id) REFERENCES users(id),
        FOREIGN KEY (rated_user_id) REFERENCES users(id),
        UNIQUE(task_id, rater_id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_rate_limits (
        rate_key TEXT PRIMARY KEY,
        hits INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stripe_connected_accounts (
        user_id INTEGER PRIMARY KEY,
        stripe_account_id TEXT NOT NULL UNIQUE,
        details_submitted INTEGER NOT NULL DEFAULT 0,
        charges_enabled INTEGER NOT NULL DEFAULT 0,
        payouts_enabled INTEGER NOT NULL DEFAULT 0,
        transfers_active INTEGER NOT NULL DEFAULT 0,
        recipient_transfer_status TEXT NOT NULL DEFAULT 'inactive',
        requirements_json TEXT NOT NULL DEFAULT '{}',
        account_version TEXT NOT NULL DEFAULT 'v1',
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS task_payments (
        task_id INTEGER PRIMARY KEY,
        stripe_session_id TEXT UNIQUE,
        stripe_payment_intent_id TEXT,
        stripe_transfer_id TEXT,
        stripe_tax_calculation_id TEXT,
        transfer_status TEXT NOT NULL DEFAULT 'held',
        connected_account_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        tax_amount_cents INTEGER NOT NULL DEFAULT 0,
        total_amount_cents INTEGER NOT NULL DEFAULT 0,
        application_fee_cents INTEGER NOT NULL DEFAULT 0,
        refund_amount_cents INTEGER NOT NULL DEFAULT 0,
        tax_code TEXT,
        tax_address_hash TEXT,
        dispute_id TEXT,
        currency TEXT NOT NULL DEFAULT 'usd',
        status TEXT NOT NULL DEFAULT 'creating',
        checkout_attempt INTEGER NOT NULL DEFAULT 0,
        checkout_url TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (task_id) REFERENCES tasks(id),
        CHECK (amount_cents > 0),
        CHECK (status IN ('creating', 'pending', 'paid', 'failed', 'expired', 'refunded', 'disputed'))
    );

    CREATE TABLE IF NOT EXISTS stripe_webhook_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
        ON sessions(expires_at);

    CREATE INDEX IF NOT EXISTS auth_rate_limits_reset_at_idx
        ON auth_rate_limits(reset_at);

    CREATE INDEX IF NOT EXISTS messages_task_id_id_idx
        ON messages(task_id, id);

    CREATE INDEX IF NOT EXISTS notifications_user_id_created_at_idx
        ON notifications(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS tasks_posted_by_id_idx
        ON tasks(posted_by, id);

    CREATE INDEX IF NOT EXISTS tasks_accepted_by_id_idx
        ON tasks(accepted_by, id);

    CREATE UNIQUE INDEX IF NOT EXISTS users_username_nocase_idx
        ON users(username COLLATE NOCASE);

    CREATE UNIQUE INDEX IF NOT EXISTS users_email_nocase_idx
        ON users(email COLLATE NOCASE);

    CREATE TRIGGER IF NOT EXISTS users_validate_insert
    BEFORE INSERT ON users
    WHEN length(trim(NEW.username)) < 2
      OR length(trim(NEW.username)) > 20
      OR length(NEW.email) > 254
      OR length(NEW.password_hash) = 0
    BEGIN
        SELECT RAISE(ABORT, 'Invalid user data');
    END;

    CREATE TRIGGER IF NOT EXISTS tasks_validate_insert
    BEFORE INSERT ON tasks
    WHEN length(trim(NEW.name)) = 0
      OR length(trim(NEW.name)) > 100
      OR length(trim(NEW.description)) = 0
      OR length(trim(NEW.description)) > 2000
      OR length(trim(NEW.location)) = 0
      OR length(trim(NEW.location)) > 100
      OR NEW.pay <= 0
      OR NEW.pay > 100000
      OR abs(NEW.pay * 100 - round(NEW.pay * 100)) > 0.0000001
      OR NEW.status NOT IN ('Available', 'Accepted', 'Completed')
      OR (NEW.status = 'Available' AND NEW.accepted_by IS NOT NULL)
      OR (NEW.status <> 'Available' AND NEW.accepted_by IS NULL)
    BEGIN
        SELECT RAISE(ABORT, 'Invalid task data');
    END;

    CREATE TRIGGER IF NOT EXISTS tasks_validate_update
    BEFORE UPDATE ON tasks
    WHEN length(trim(NEW.name)) = 0
      OR length(trim(NEW.name)) > 100
      OR length(trim(NEW.description)) = 0
      OR length(trim(NEW.description)) > 2000
      OR length(trim(NEW.location)) = 0
      OR length(trim(NEW.location)) > 100
      OR NEW.pay <= 0
      OR NEW.pay > 100000
      OR abs(NEW.pay * 100 - round(NEW.pay * 100)) > 0.0000001
      OR NEW.status NOT IN ('Available', 'Accepted', 'Completed')
      OR (NEW.status = 'Available' AND NEW.accepted_by IS NOT NULL)
      OR (NEW.status <> 'Available' AND NEW.accepted_by IS NULL)
    BEGIN
        SELECT RAISE(ABORT, 'Invalid task data');
    END;

    CREATE TRIGGER IF NOT EXISTS tasks_validate_references_insert
    BEFORE INSERT ON tasks
    WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.posted_by)
      OR (NEW.accepted_by IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.accepted_by))
    BEGIN
        SELECT RAISE(ABORT, 'Invalid task user');
    END;

    CREATE TRIGGER IF NOT EXISTS tasks_validate_references_update
    BEFORE UPDATE OF posted_by, accepted_by ON tasks
    WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.posted_by)
      OR (NEW.accepted_by IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.accepted_by))
    BEGIN
        SELECT RAISE(ABORT, 'Invalid task user');
    END;

    CREATE TRIGGER IF NOT EXISTS messages_validate_insert
    BEFORE INSERT ON messages
    WHEN length(trim(NEW.message)) = 0 OR length(NEW.message) > 500
    BEGIN
        SELECT RAISE(ABORT, 'Invalid message');
    END;

    CREATE TRIGGER IF NOT EXISTS messages_validate_references_insert
    BEFORE INSERT ON messages
    WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.sender_id)
    BEGIN
        SELECT RAISE(ABORT, 'Invalid message reference');
    END;

    CREATE TRIGGER IF NOT EXISTS notifications_validate_references_insert
    BEFORE INSERT ON notifications
    WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id)
      OR (NEW.task_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id))
    BEGIN
        SELECT RAISE(ABORT, 'Invalid notification reference');
    END;

    CREATE TRIGGER IF NOT EXISTS ratings_validate_insert
    BEFORE INSERT ON ratings
    WHEN NEW.rating < 1 OR NEW.rating > 5
      OR length(coalesce(NEW.comment, '')) > 500
    BEGIN
        SELECT RAISE(ABORT, 'Invalid rating');
    END;

    CREATE TRIGGER IF NOT EXISTS ratings_validate_references_insert
    BEFORE INSERT ON ratings
    WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id = NEW.task_id)
      OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.rater_id)
      OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.rated_user_id)
    BEGIN
        SELECT RAISE(ABORT, 'Invalid rating reference');
    END;

    CREATE TRIGGER IF NOT EXISTS notifications_validate_update
    BEFORE UPDATE OF is_read ON notifications
    WHEN NEW.is_read NOT IN (0, 1)
    BEGIN
        SELECT RAISE(ABORT, 'Invalid notification state');
    END;
`;

async function initializeDatabase() {
    await db.exec(schema);
    const migrations = {
        users: [
            ["full_name", "TEXT NOT NULL DEFAULT ''"],
            ["location_latitude", "REAL"],
            ["location_longitude", "REAL"]
        ],
        tasks: [
            ["location_latitude", "REAL"],
            ["location_longitude", "REAL"]
        ],
        stripe_connected_accounts: [
            ["recipient_transfer_status", "TEXT NOT NULL DEFAULT 'inactive'"],
            ["requirements_json", "TEXT NOT NULL DEFAULT '{}'"],
            ["account_version", "TEXT NOT NULL DEFAULT 'v1'"]
        ],
        task_payments: [
            ["stripe_transfer_id", "TEXT"],
            ["stripe_tax_calculation_id", "TEXT"],
            ["transfer_status", "TEXT NOT NULL DEFAULT 'held'"],
            ["tax_amount_cents", "INTEGER NOT NULL DEFAULT 0"],
            ["total_amount_cents", "INTEGER NOT NULL DEFAULT 0"],
            ["application_fee_cents", "INTEGER NOT NULL DEFAULT 0"],
            ["refund_amount_cents", "INTEGER NOT NULL DEFAULT 0"],
            ["tax_code", "TEXT"],
            ["tax_address_hash", "TEXT"],
            ["dispute_id", "TEXT"]
        ]
    };
    for (const [table, columnsToAdd] of Object.entries(migrations)) {
        const existing = await db.prepare(`PRAGMA table_info(${table})`).all();
        const columnNames = new Set(existing.map(column => column.name));
        for (const [column, definition] of columnsToAdd) {
            if (!columnNames.has(column)) {
                await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
            }
        }
    }
}

db.ready = db.unconfiguredProduction
    ? Promise.reject(new Error("No hosted database is configured for production."))
    : db.postgres
        ? db.prepare("SELECT 1 AS ready").get().then(() => {})
        : initializeDatabase();
db.ready.then(
    () => console.log("Quick Tasks database is ready!"),
    () => {}
);

module.exports = db;
