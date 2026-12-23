const { AsyncLocalStorage } = require("node:async_hooks");
const { DatabaseSync } = require("node:sqlite");
const { createClient } = require("@libsql/client");
const { Pool, types } = require("pg");

types.setTypeParser(20, value => Number(value));
types.setTypeParser(1700, value => Number(value));

class DatabaseAdapter {
    constructor() {
        this.postgres = Boolean(process.env.SUPABASE_DATABASE_URL);
        this.remote = Boolean(process.env.TURSO_DATABASE_URL) && !this.postgres;
        this.unconfiguredProduction =
            process.env.NODE_ENV === "production" && !this.remote && !this.postgres;
        this.context = new AsyncLocalStorage();

        if (this.unconfiguredProduction) {
            this.client = null;
            this.local = null;
            return;
        }

        if (this.postgres) {
            this.client = new Pool({
                connectionString: process.env.SUPABASE_DATABASE_URL,
                ssl: { rejectUnauthorized: false },
                max: 1,
                idleTimeoutMillis: 10000,
                connectionTimeoutMillis: 10000
            });
            this.local = null;
        } else if (this.remote) {
            if (!process.env.TURSO_AUTH_TOKEN) {
                throw new Error("TURSO_AUTH_TOKEN is required with TURSO_DATABASE_URL.");
            }
            this.client = createClient({
                url: process.env.TURSO_DATABASE_URL,
                authToken: process.env.TURSO_AUTH_TOKEN
            });
            this.local = null;
        } else {
            const path = require("node:path");
            this.local = new DatabaseSync(
                process.env.QUICKTASKS_DB_PATH ||
                    path.join(__dirname, "quicktasks.db")
            );
            this.local.exec("PRAGMA foreign_keys = ON;");
            this.client = null;
        }
    }

    prepare(sql) {
        const adapter = this;
        return {
            get(...args) {
                if (adapter.unconfiguredProduction) {
                    throw new Error("Turso Cloud is not configured for production.");
                }
                const current = adapter.context.getStore();
                if (current?.kind === "local") {
                    return adapter.local.prepare(sql).get(...args);
                }
                if (!adapter.remote) {
                    return adapter.local.prepare(sql).get(...args);
                }
                if (adapter.postgres) return adapter.pgQuery(sql, args, current?.transaction).then(result => result.rows[0]);
                const client = current?.transaction || adapter.client;
                return client.execute({ sql, args }).then(result => result.rows[0]);
            },
            all(...args) {
                if (adapter.unconfiguredProduction) {
                    throw new Error("Turso Cloud is not configured for production.");
                }
                const current = adapter.context.getStore();
                if (current?.kind === "local") {
                    return adapter.local.prepare(sql).all(...args);
                }
                if (!adapter.remote) {
                    return adapter.local.prepare(sql).all(...args);
                }
                if (adapter.postgres) return adapter.pgQuery(sql, args, current?.transaction).then(result => result.rows);
                const client = current?.transaction || adapter.client;
                return client.execute({ sql, args }).then(result => result.rows);
            },
            run(...args) {
                if (adapter.unconfiguredProduction) {
                    throw new Error("Turso Cloud is not configured for production.");
                }
                const current = adapter.context.getStore();
                if (current?.kind === "local") {
                    return adapter.local.prepare(sql).run(...args);
                }
                if (!adapter.remote) {
                    return adapter.local.prepare(sql).run(...args);
                }
                if (adapter.postgres) {
                    let pgSql = sql;
                    if (/^\s*INSERT\s+INTO\s+(?:public\.)?(?:users|tasks|messages|notifications|ratings)\b/i.test(pgSql) && !/\bRETURNING\b/i.test(pgSql)) {
                        pgSql = `${pgSql.trim().replace(/;$/, "")} RETURNING id`;
                    }
                    return adapter.pgQuery(pgSql, args, current?.transaction).then(result => ({
                        changes: result.rowCount,
                        lastInsertRowid: result.rows[0]?.id === undefined ? undefined : Number(result.rows[0].id)
                    }));
                }
                const client = current?.transaction || adapter.client;
                return client.execute({ sql, args }).then(result => ({
                    changes: result.rowsAffected,
                    lastInsertRowid: result.lastInsertRowid === undefined
                        ? undefined
                        : Number(result.lastInsertRowid)
                }));
            }
        };
    }

    exec(sql) {
        if (this.unconfiguredProduction) {
            throw new Error("Turso Cloud is not configured for production.");
        }
        const current = this.context.getStore();
        if (this.postgres) return (current?.transaction || this.client).query(sql);
        if (current?.kind === "local") {
            return this.local.exec(sql);
        }
        if (!this.remote) {
            return this.local.exec(sql);
        }
        const client = current?.transaction || this.client;
        return client.executeMultiple(sql);
    }

    async transaction(callback) {
        if (this.unconfiguredProduction) {
            throw new Error("Turso Cloud is not configured for production.");
        }
        if (this.postgres) {
            const transaction = await this.client.connect();
            try {
                await transaction.query("BEGIN");
                const result = await this.context.run({ transaction }, callback);
                await transaction.query("COMMIT");
                return result;
            } catch (error) {
                await transaction.query("ROLLBACK");
                throw error;
            } finally {
                transaction.release();
            }
        }
        if (!this.remote) {
            this.local.exec("BEGIN IMMEDIATE");
            try {
                const result = await this.context.run({ kind: "local" }, callback);
                this.local.exec("COMMIT");
                return result;
            } catch (error) {
                this.local.exec("ROLLBACK");
                throw error;
            }
        }

        const transaction = await this.client.transaction("write");
        try {
            const result = await this.context.run({ transaction }, callback);
            await transaction.commit();
            return result;
        } catch (error) {
            await transaction.rollback();
            throw error;
        } finally {
            transaction.close();
        }
    }

    close() {
        if (this.postgres) return this.client.end();
        if (this.remote) this.client.close();
        else this.local.close();
    }

    pgQuery(sql, args = [], transaction) {
        let index = 0;
        const converted = sql.replace(/\?/g, () => `$${++index}`);
        return (transaction || this.client).query(converted, args);
    }
}

module.exports = DatabaseAdapter;
