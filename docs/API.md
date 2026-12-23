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
| `GET /api/payments/config` | No | Return whether Stripe sandbox Connect/Payments are configured and the publishable key. |
| `GET /api/payments/status` | Yes | Return the signed-in worker's Accounts v2 transfer readiness. |
| `POST /api/payments/connect/session` | Yes | Create or reuse the user's Accounts v2 recipient account and return an embedded Account Session client secret. |
| `POST /api/tasks/:id/payment-intent` | Yes | Calculate US customer tax and create/reuse a platform PaymentIntent after a worker accepts the task. Body includes the full task service address. |
| `POST /api/tasks/:id/approve-payment` | Yes | After the worker completes the task, create the Connect transfer to the worker. Only the task poster can approve it. |
| `POST /api/tasks/:id/refund` | Yes | Fully refund a paid task before the worker transfer is released. Only the task poster can call this route. |
| `POST /api/payments/webhook` | Stripe snapshot signature | Process platform payment, refund, and dispute events idempotently. |
| `POST /api/payments/accounts-webhook` | Stripe thin signature | Process Accounts v2 capability and requirements updates idempotently. |
| `POST /api/payments/connect-webhook` | Stripe connected-account snapshot signature | Process connected-account payout failures idempotently. |
| `POST /api/auth/register` | No | Create an account. Body: `{ "username", "fullName", "email", "password", "latitude", "longitude" }`. Precise coordinates are required at signup and remain private. |
| `POST /api/auth/login` | No | Start a session. Body: `{ "email", "password" }`. |
| `GET /api/auth/me` | Yes | Return the signed-in user. |
| `POST /api/auth/logout` | Yes | End the current session. |
| `GET /api/tasks?page=1&limit=30&sort=nearby` | No | List tasks closest to the signed-in user's private location first. Supports `nearby`, `newest`, `highest`, and `lowest`; `limit` can be 1–100. Returns rounded `distance_miles`, never raw coordinates. |
| `POST /api/tasks` | Yes | Post a task. Body: `{ "name", "description", "pay", "location", "category", "latitude?", "longitude?" }`. Uses the account's saved location unless a task-specific location is supplied. |
| `PUT /api/users/location` | Yes | Update your private precise location. Body: `{ "latitude", "longitude" }`. |
| `PUT /api/tasks/:id` | Yes | Edit your own available task. |
| `PUT /api/tasks/:id/accept` | Yes | Accept an available task as the current user. |
| `PUT /api/tasks/:id/complete` | Yes | Mark a paid task you accepted as complete. The worker cannot mark it complete before the poster's payment succeeds. |
| `DELETE /api/tasks/:id` | Yes | Delete your own available task. |
| `GET /api/users/profile` | Yes | Read your own profile and activity totals. |
| `PUT /api/users/profile` | Yes | Update your bio. Body: `{ "bio" }`. |
| `GET /api/users/:username` | No | Read a public profile. |
| `PUT /api/users/profile/avatar` | Yes | Set or replace your profile photo. Send the image file as the raw request body with `Content-Type: image/jpeg`, `image/png`, or `image/webp`; the limit is 256 KB. |
| `DELETE /api/users/profile/avatar` | Yes | Remove your profile photo. |
| `GET /api/users/:username/avatar` | No | Read a public profile photo. Returns the image bytes or `404` if the user has no photo. |
| `GET /api/conversations` | Yes | List conversations for tasks the current user posted or accepted, with the latest message in each. |
| `POST /api/messages` | Yes | Send a message. Body: `{ "taskId", "message" }`. |
| `POST /api/messages/:taskId/image` | Yes | Send a photo in a conversation. Send the image file as the raw request body with `Content-Type: image/jpeg`, `image/png`, or `image/webp`; the limit is 700 KB. |
| `GET /api/messages/:taskId` | Yes | Read messages for a task you posted or accepted. |
| `GET /api/messages/:taskId/:messageId/image` | Yes | Read a photo sent in that conversation. Only the task poster or accepted worker can read it. |
| `GET /api/notifications` | Yes | List the current user's notifications. |
| `PUT /api/notifications/:id/read` | Yes | Mark one of your notifications as read. |
| `POST /api/ratings` | Yes | Rate the other participant after a task is complete. Body: `{ "taskId", "ratedUserId", "rating", "comment?" }`. |
| `GET /api/ratings/user/:userId` | No | List ratings received by a user. |

The task list returns `{ "success": true, "tasks": [], "pagination": { "page": 1, "limit": 30, "total": 0, "pages": 0, "hasMore": false } }`. `hasMore` tells the browser whether to request the next page.

## Safety checks

Task records include their creation time. The website displays this date and time using the viewer's local time zone.

The server validates input before writing it. Database constraints provide a second check for task amounts, task status changes, message length, rating ranges, case-insensitive account uniqueness, and task/user references. Accept and complete operations use a database transaction so two people cannot both claim the same available task.

Signup and login are limited to 20 attempts per IP in 15 minutes. The counter is stored in the configured database so separate Vercel instances share the same limit. The app stores a keyed hash of the IP-based limiter key rather than the raw key.

Profile photos and message photos are compressed in the browser before upload, then stored in the configured database. The server checks the declared image type against the file signature and enforces the byte limits. Profile photos are public like the rest of a public profile. Message photos are only served to the two participants in that task's conversation.
