# Dispatch Security Specification

## 1. Data Invariants
1. Every document lives under `/users/{userId}/...` and belongs strictly to `userId` (`ownerId == request.auth.uid`).
2. Only authenticated, email-verified users may read or write their own workspace data (`request.auth.token.email_verified == true`).
3. No PII (email, phone, address) is stored in any Firestore document.
4. Every document ID on single-document operations (`get`, `create`, `update`, `delete`) must satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars).
5. `ownerId` and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
6. Task subcollection logs (`/tasks/{taskId}/logs/{logId}`) require the parent task document to exist and belong to `request.auth.uid`.
7. Checkpoint chunk documents (`/checkpoints/{sessionKey}/chunks/{chunkId}`) require the parent checkpoint metadata document to exist and belong to `request.auth.uid`, and stay strictly under 450,000 characters.
8. Every `allow list` rule explicitly enforces `isOwner(userId) && resource.data.ownerId == request.auth.uid`.
9. Every `update` rule invokes `isValid[Entity](incoming())` and uses `affectedKeys().hasOnly(...)` in named action branches.
10. Arrays (`ChiefMessage.actions`) are strictly bounded (`<= 16` items) with element type checking on index `0` when non-empty.

## 2. The "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-user task read**: User B requests `get /users/userA/tasks/task1`.
2. **Identity spoofing on task create**: User A creates `/users/userA/tasks/t1` with `ownerId: "userB"`.
3. **Shadow field on task create**: User A creates `/users/userA/tasks/t1` with extra key `isAdmin: true`.
4. **Unverified email write**: User A with `email_verified: false` creates `/users/userA/tasks/t1`.
5. **Poisoned ID**: User A creates `/users/userA/tasks/bad$id..with/chars`.
6. **Oversized deliverable**: User A updates `/users/userA/tasks/t1` with `deliverable` string > 25,000 chars.
7. **Invalid enum state**: User A sets `column: "archived"` or `assigneeId: "hacker"`.
8. **Timestamp forgery**: User A creates a message with `createdAt` set to a client past timestamp instead of `request.time`.
9. **Immutable owner tampering**: User A updates `/users/userA/tasks/t1` changing `ownerId`.
10. **Orphaned log write**: User A creates `/users/userA/tasks/nonexistent/logs/l1`.
11. **Unbounded actions array**: User A creates `/users/userA/messages/m1` with 25 entries in `actions`.
12. **Blanket list query**: User B runs `list /users/userA/tasks` without matching ownership.
13. **Admin email spoof**: User B with `email: "swiftugandan@gmail.com"` and `email_verified: false` requests `get /users/userA/settings/config`.
14. **Settings value poisoning**: User A updates `/users/userA/settings/config` with `maxAutoRevisions: 99`, `disabledActors: ["elena"]`, or `chiefCustomGuidance` > 1,000 chars.
15. **Settings shadow field**: User A writes `/users/userA/settings/config` with extra key `role: "admin"`.
16. **Cross-user settings write**: User B attempts to update `/users/userA/settings/config`.

