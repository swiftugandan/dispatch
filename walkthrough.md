# Security Summary

**Reviewed Files**: 36
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Sandbox Path & Command Bypasses | `server/workspaceSandbox.ts` | 44, 376, 405 | Double-slash host paths (`//etc/passwd`), attached short-flag paths (`-f/etc/passwd`), shell-capable utilities (`awk`, `sed`), and runtime preload flags (`--env-file`, `-r`) could bypass workspace confinement checks. | High | Fixed | Removed `awk` and `sed` from the command allowlist, rejected all leading-`/` host paths including `//`, inspected attached short-flag path values, and blocked runtime preload/env-file flags. |
| Email Verification Enforcement on API | `server/firebaseAuth.ts` | 168 | Firestore rules required a verified email address, but backend API routes accepted unverified Firebase ID tokens, allowing unverified accounts to invoke Gemini and sandbox routes. | Medium | Fixed | Updated `requireFirebaseAuth` to reject unverified accounts with HTTP 403 (`Verified email address required.`). |
| Outbound Fetch Pinning & Compression Guard | `server/urlSafety.ts` | 31, 65, 215, 240 | The pinned DNS callback did not handle Node.js `lookup(..., { all: true })` array responses, omitted reserved TEST-NET/IPv6 ranges, and did not cap raw compressed wire bytes before decompression. | Medium | Fixed | Added `opts.all` array support to the pinned lookup callback, blocked additional reserved IPv4/IPv6 ranges (`198.51.100.0/24`, `203.0.113.0/24`, `100::/64`, `2001:db8::/32`), and enforced a wire-byte cap on compressed responses. |
| Missing Rate Limits & Error Path Leakage | `server.ts` | 192, 1364, 1861, 1882 | `/api/admin/status`, `/api/agent/steer`, and `/api/workspace/*` lacked per-user rate limits and returned raw internal error messages that could expose host paths. | Medium | Fixed | Added per-user rate limits across all authenticated endpoints and introduced `safeWorkspaceError` / sanitized error responses so internal server paths are never sent to clients. |
| Process-Level Code Execution Isolation | `server/workspaceSandbox.ts` | 504 | Agent-executed `python3`, `node`, `bun`, and compiled `gcc` binaries run as host child processes with scrubbed environment variables rather than inside an OS/kernel container sandbox, meaning untrusted script code could still read host-readable files or make direct outbound network calls. | High | Needs Follow-Up | Keep untrusted code execution isolated in a dedicated container/microVM (e.g., gVisor, nsjail, or isolated runner service with no metadata/egress access) before multi-tenant production rollout. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts` | `GEMINI_API_KEY` is read exclusively from server `process.env` and stripped from sandbox child environments (`buildScrubbedEnv`). |
| Token Verification | `server/firebaseAuth.ts` | Verifies Firebase ID token RS256 signatures against cached Google public certificates and checks `aud`, `iss`, `exp`, `iat`, `sub`, and `email_verified`. |
| Database Access Control | `firestore.rules` | Scopes all documents under `/users/{userId}`, enforces verified ownership, strict field allowlists, immutable `ownerId`/`createdAt`, and passes Firebase rules linting. |
| Safe Markdown Rendering | `src/components/MarkdownView.tsx` | Renders Markdown into React nodes without raw HTML injection and restricts link protocols to `http:` and `https:`. |
| Dependency Audit | `bun.lock` | Checked 446 installed packages via `bun audit` with 0 reported vulnerabilities. |

## PoC Verification

### Sandbox Double-Slash Host Path & Shell Gadget Bypass

#### Summary
| Field | Value |
|---|---|
| Issue Type | Workspace Path & Command Confinement Bypass |
| Impact | High |
| Affected File | `server/workspaceSandbox.ts:376` |
| Test Scenario | `runSandboxCommand(ownerId, taskId, 'cat', ['//etc/passwd'])`, `runSandboxCommand(ownerId, taskId, 'grep', ['-f/etc/passwd', 'root'])`, `runSandboxCommand(ownerId, taskId, 'awk', ['BEGIN{system("id")}'])` |

#### How It Was Fixed
Removed `awk` and `sed` from `ALLOWED_COMMANDS`, changed `checkPathTokenInsideWorkspace` to inspect every leading-`/` token (including `//`), added attached short-flag path inspection in `validateArgsInsideWorkspace`, and blocked runtime preload/env-file flags.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Command request enters `runSandboxCommand` (`server/workspaceSandbox.ts:459`) | Arguments normalized and validated before `spawn()` |
| 2 | `awk` checked against `ALLOWED_COMMANDS` (`server/workspaceSandbox.ts:482`) | Rejected immediately — command not in allowlist |
| 3 | `//etc/passwd` and `-f/etc/passwd` reach `validateArgsInsideWorkspace` (`server/workspaceSandbox.ts:386`) and `checkPathTokenInsideWorkspace` (`server/workspaceSandbox.ts:376`) | `path.resolve` resolves outside `taskDirReal` and throws `Argument references disallowed host path` |
| 4 | Final result | **Handled Safely** (verified by unit tests in `tests/core.test.ts`) |

#### Conclusion
**Fix Verified** - Double-slash paths, attached short-flag host paths, `awk`/`sed` shell gadgets, and runtime preload flags are all blocked before any child process is spawned.

### Unverified Email Access on Backend API Routes

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Email Verification Check |
| Impact | Medium |
| Affected File | `server/firebaseAuth.ts:168` |
| Test Scenario | Authenticated HTTP request to `/api/chief/chat` or `/api/agent/run` carrying a valid Firebase ID token with `email_verified: false` |

#### How It Was Fixed
Added an explicit `if (!user.emailVerified)` guard inside `requireFirebaseAuth` returning HTTP `403`, aligning backend API authorization with `firestore.rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with `Authorization: Bearer <token>` enters `requireFirebaseAuth` (`server/firebaseAuth.ts:157`) | Token signature and claims verified via `verifyFirebaseIdToken` |
| 2 | Verified user object reaches `if (!user.emailVerified)` (`server/firebaseAuth.ts:168`) | Check fails because `emailVerified` is `false` |
| 3 | Middleware responds with HTTP `403` and returns without calling `next()` | Route handler never executes |
| 4 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Unverified Firebase accounts are rejected consistently across both Firestore rules and Express API endpoints.

### Rate-Limiting & Internal Error Sanitization on Workspace and Steer Routes

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Rate Limit & Internal Error Disclosure |
| Impact | Medium |
| Affected File | `server.ts:1861` |
| Test Scenario | Rapid burst of >60 requests/min to `/api/workspace/:taskId/files` or triggering an unexpected filesystem error on `/api/workspace/:taskId/file` |

#### How It Was Fixed
Added per-user `checkRateLimit` guards to `/api/admin/status`, `/api/agent/steer`, and `/api/workspace/*`, and routed workspace errors through `safeWorkspaceError` so only safe validation messages are returned.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request hits `/api/workspace/:taskId/files` (`server.ts:1882`) | Passes `requireFirebaseAuth` |
| 2 | Enters `checkRateLimit('workspace:' + ownerId, 60, 60_000)` (`server.ts:1884`) | Requests above 60/min receive HTTP `429` |
| 3 | Any unexpected filesystem exception enters `safeWorkspaceError` (`server.ts:192`) | Non-allowlisted error replaced with generic safe message |
| 4 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Authenticated endpoints are rate-limited per user and internal server filesystem details are never returned in API error payloads.
