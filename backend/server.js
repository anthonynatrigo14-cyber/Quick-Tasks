
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const path = require("path");
const db = require("./database");
const DatabaseRateLimitStore = require("./database-rate-limit-store");
const SQLiteSessionStore = require("./sqlite-session-store");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET;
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

app.use(helmet({ contentSecurityPolicy: false }));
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


// ========================================
// REGISTER
// ========================================

app.post("/api/auth/register", authRateLimit, async (req, res) => {

    const {
        username,
        email,
        password
    } = req.body;


    if (
        typeof username !== "string" ||
        typeof email !== "string" ||
        typeof password !== "string"
    ) {

        return res.status(400).json({
            error:
                "Please provide a username, email, and password."
        });

    }


    const cleanUsername =
        username.trim();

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
                    password_hash
                )
                VALUES (?, ?, ?)
            `).run(
                cleanUsername,
                cleanEmail,
                passwordHash
            );


        const user = {

            id:
                Number(
                    result.lastInsertRowid
                ),

            username:
                cleanUsername,

            email:
                cleanEmail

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
                password_hash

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
                    user.email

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


    res.json({

        authenticated: true,

        user:
            req.session.user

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
        category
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


    try {

        const result =
            await db.prepare(`
                INSERT INTO tasks (
                    name,
                    description,
                    category,
                    pay,
                    location,
                    posted_by
                )

                VALUES (?, ?, ?, ?, ?, ?)
            `).run(

                name.trim(),

                description.trim(),

                category ||
                    "Other",

                Math.round(pay * 100) / 100,

                location.trim(),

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

                    poster.username
                        AS posted_by_username,

                    accepted.username
                        AS accepted_by_username

                FROM tasks

                JOIN users AS poster
                    ON tasks.posted_by = poster.id

                LEFT JOIN users AS accepted
                    ON tasks.accepted_by = accepted.id

                ORDER BY
                    tasks.created_at DESC,
                    tasks.id DESC
                LIMIT ? OFFSET ?
            `).all(limit, offset);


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
                        bio,
                        created_at,
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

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
                        bio,
                        created_at,
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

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
                        (SELECT COUNT(*) FROM tasks
                         WHERE posted_by = users.id) AS posted_count,
                        (SELECT COUNT(*) FROM tasks
                         WHERE status = 'Completed'
                           AND (posted_by = users.id OR accepted_by = users.id))
                            AS completed_count,
                        (SELECT ROUND(AVG(rating), 1) FROM ratings
                         WHERE rated_user_id = users.id) AS average_rating

                    FROM users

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
                        messages.created_at

                    FROM messages

                    JOIN users
                        ON messages.sender_id =
                           users.id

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
                        messages.created_at

                    FROM messages

                    JOIN users
                        ON messages.sender_id =
                           users.id

                    WHERE messages.task_id = ?

                    ORDER BY
                        messages.created_at ASC
                `).all(
                    taskId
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

