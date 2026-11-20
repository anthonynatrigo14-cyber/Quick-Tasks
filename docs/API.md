# Quick Tasks API

The browser and Express server share one website origin. All API routes begin with `/api`; the browser sends and receives JSON and includes the login session cookie automatically.

## Common rules

- Successful responses use HTTP `2xx` and include `success: true` on write operations.
- Errors use an HTTP error status and a JSON body such as `{"error":"Please enter a valid email address."}`.
- `401` means the visitor needs to log in. `403` means they are logged in but cannot do that action. `404` means the record or API route was not found. `409` means the request conflicts with a change another person already made. `429` means the signup/login attempt limit was reached. `400` means the request needs to be corrected.
- Task statuses are `Available`, `Accepted`, and `Completed`.
- Money is a positive dollar amount with up to two decimal places.
- Login uses an HTTP-only, same-site session cookie. The production cookie is secure and only travels over HTTPS.

## Routes

| Method and path | Login required | Purpose |
| --- | --- | --- |
| `GET /api/health` | No | Check that the server is running. |
| `POST /api/auth/register` | No | Create an account. Body: `{ "username", "email", "password" }`. |
| `POST /api/auth/login` | No | Start a session. Body: `{ "email", "password" }`. |
| `GET /api/auth/me` | Yes | Return the signed-in user. |
| `POST /api/auth/logout` | Yes | End the current session. |
| `GET /api/tasks?page=1&limit=30` | No | List tasks, newest first. `limit` can be 1–100. |
| `POST /api/tasks` | Yes | Post a task. Body: `{ "name", "description", "pay", "location", "category" }`. |
| `PUT /api/tasks/:id` | Yes | Edit your own available task. |
| `PUT /api/tasks/:id/accept` | Yes | Accept an available task as the current user. |
| `PUT /api/tasks/:id/complete` | Yes | Mark a task you accepted as complete. |
| `DELETE /api/tasks/:id` | Yes | Delete your own available task. |
| `GET /api/users/profile` | Yes | Read your own profile and activity totals. |
| `PUT /api/users/profile` | Yes | Update your bio. Body: `{ "bio" }`. |
| `GET /api/users/:username` | No | Read a public profile. |
| `POST /api/messages` | Yes | Send a message. Body: `{ "taskId", "message" }`. |
| `GET /api/messages/:taskId` | Yes | Read messages for a task you posted or accepted. |
| `GET /api/notifications` | Yes | List the current user's notifications. |
| `PUT /api/notifications/:id/read` | Yes | Mark one of your notifications as read. |
| `POST /api/ratings` | Yes | Rate the other participant after a task is complete. Body: `{ "taskId", "ratedUserId", "rating", "comment?" }`. |
| `GET /api/ratings/user/:userId` | No | List ratings received by a user. |

The task list returns `{ "success": true, "tasks": [], "pagination": { "page": 1, "limit": 30, "total": 0, "pages": 0, "hasMore": false } }`. `hasMore` tells the browser whether to request the next page.

## Safety checks

The server validates input before writing it. Database constraints provide a second check for task amounts, task status changes, message length, rating ranges, case-insensitive account uniqueness, and task/user references. Accept and complete operations use a database transaction so two people cannot both claim the same available task.

Signup and login are limited to 20 attempts per IP in 15 minutes. The counter is stored in SQLite or Turso so separate Vercel instances share the same limit. The app stores a keyed hash of the IP-based limiter key rather than the raw key.
