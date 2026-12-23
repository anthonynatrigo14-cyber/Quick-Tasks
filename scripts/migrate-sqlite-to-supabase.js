const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Pool, types } = require("pg");

types.setTypeParser(20, value => Number(value));

const tables = [
    "users", "tasks", "messages", "user_profile_images", "message_images",
    "notifications", "ratings", "sessions", "auth_rate_limits",
    "stripe_connected_accounts", "task_payments", "stripe_webhook_events"
];

async function main() {
    const destinationUrl = process.env.SUPABASE_DATABASE_URL;
    if (!destinationUrl) throw new Error("SUPABASE_DATABASE_URL is required.");

    const sourcePath = process.env.QUICKTASKS_DB_PATH || path.join(__dirname, "..", "backend", "quicktasks.db");
    const source = new DatabaseSync(sourcePath, { readOnly: true });
    const destination = new Pool({
        connectionString: destinationUrl,
        ssl: { rejectUnauthorized: false },
        max: 1,
        connectionTimeoutMillis: 10000
    });
    const client = await destination.connect();

    try {
        const sourceTables = new Set(source.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all().map(row => row.name));
        const data = new Map();
        for (const table of tables) {
            if (!sourceTables.has(table)) continue;
            const columns = source.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name);
            if (columns.length === 0) continue;
            const rows = source.prepare(`SELECT * FROM "${table}"`).all();
            data.set(table, { columns, rows });
        }

        await client.query("BEGIN");
        for (const table of tables) {
            const target = await client.query(`SELECT count(*)::int AS count FROM public."${table}"`);
            if (target.rows[0].count !== 0) {
                throw new Error(`Destination table ${table} is not empty; migration stopped without overwriting data.`);
            }
        }

        const migrated = {};
        for (const table of tables) {
            const entry = data.get(table);
            if (!entry?.rows.length) {
                migrated[table] = 0;
                continue;
            }

            const destinationColumns = await client.query(
                "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
                [table]
            );
            const supported = new Set(destinationColumns.rows.map(row => row.column_name));
            const columns = entry.columns.filter(column => supported.has(column));
            if (columns.length === 0) throw new Error(`No compatible columns found for ${table}.`);
            const names = columns.map(column => `"${column}"`).join(", ");
            const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");

            for (const row of entry.rows) {
                const values = columns.map(column => {
                    const value = row[column];
                    return value instanceof Uint8Array ? Buffer.from(value) : value;
                });
                await client.query(`INSERT INTO public."${table}" (${names}) VALUES (${placeholders})`, values);
            }
            migrated[table] = entry.rows.length;
        }

        for (const table of tables) {
            const entry = data.get(table);
            if (!entry?.columns.includes("id") || entry.rows.length === 0) continue;
            await client.query(
                `SELECT setval(pg_get_serial_sequence('public."${table}"', 'id'), (SELECT max(id) FROM public."${table}"), true)`
            );
        }

        await client.query("COMMIT");
        process.stdout.write(`${JSON.stringify({ source: sourcePath, migrated })}\n`);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
        await destination.end();
        source.close();
    }
}

main().catch(error => {
    process.stderr.write(`Migration failed: ${error.message}\n`);
    process.exitCode = 1;
});
