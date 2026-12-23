const { createClient } = require("@libsql/client");
const { Pool, types } = require("pg");

types.setTypeParser(20, value => Number(value));

const tables = [
    "users", "tasks", "messages", "user_profile_images", "message_images",
    "notifications", "ratings", "sessions", "auth_rate_limits",
    "stripe_connected_accounts", "task_payments", "stripe_webhook_events"
];

async function main() {
    const sourceUrl = process.env.TURSO_DATABASE_URL;
    const sourceToken = process.env.TURSO_AUTH_TOKEN;
    const destinationUrl = process.env.SUPABASE_DATABASE_URL;
    if (!sourceUrl || !sourceToken || !destinationUrl) {
        throw new Error("Set TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, and SUPABASE_DATABASE_URL before migrating.");
    }

    const source = createClient({ url: sourceUrl, authToken: sourceToken });
    const destination = new Pool({ connectionString: destinationUrl, ssl: { rejectUnauthorized: false }, max: 1 });
    const client = await destination.connect();
    try {
        const sourceTables = await source.execute("SELECT name FROM sqlite_master WHERE type = 'table'");
        const available = new Set(sourceTables.rows.map(row => row.name));
        const data = new Map();
        for (const table of tables) {
            if (!available.has(table)) continue;
            const sourceColumns = await source.execute(`PRAGMA table_info("${table}")`);
            const columns = sourceColumns.rows.map(row => row.name);
            const selected = columns.map(column => `"${column}"`).join(", ");
            const result = await source.execute(`SELECT ${selected} FROM "${table}"`);
            data.set(table, { columns, rows: result.rows });
        }

        await client.query("BEGIN");
        for (const table of tables) {
            const target = await client.query(`SELECT count(*)::int AS count FROM public."${table}"`);
            if (target.rows[0].count !== 0) {
                throw new Error(`Destination table ${table} is not empty; migration stopped without overwriting data.`);
            }
        }

        const counts = {};
        for (const table of tables) {
            const entry = data.get(table);
            if (!entry?.rows.length) { counts[table] = 0; continue; }
            const destinationColumns = await client.query(
                "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
                [table]
            );
            const supported = new Set(destinationColumns.rows.map(row => row.column_name));
            const columns = entry.columns.filter(column => supported.has(column));
            const names = columns.map(column => `"${column}"`).join(", ");
            const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
            for (const row of entry.rows) {
                const values = columns.map(column => {
                    const value = row[column];
                    return value instanceof Uint8Array ? Buffer.from(value) : value;
                });
                await client.query(`INSERT INTO public."${table}" (${names}) VALUES (${placeholders})`, values);
            }
            counts[table] = entry.rows.length;
        }

        for (const table of tables) {
            const entry = data.get(table);
            if (!entry?.columns.includes("id") || entry.rows.length === 0) continue;
            await client.query(
                `SELECT setval(pg_get_serial_sequence('public."${table}"', 'id'), (SELECT max(id) FROM public."${table}"), true)`
            );
        }
        await client.query("COMMIT");
        process.stdout.write(`${JSON.stringify({ migrated: counts })}\n`);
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
