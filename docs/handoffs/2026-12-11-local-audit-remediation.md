# Local audit remediation

## Summary

The local review branch combines the outbound follow-up to PR #48, the sensitive-text corrections, the Dependabot replacement changes, and the CodeQL fixes. The source candidate is `fb65033edd4326295189714d8f7be7be8395b2cb`, based on `origin/main` at `aa62d9cee11a47b634bcb4f56f2f6233e41dd2b5`. The original dashboard, backup, and PR #48 worktrees retain their edits. Windows verification includes the test-only follow-up at `107efb50afd8f0ac47f11beeddcd89dca1315180`.

Messenger queues later replies behind an echo hold, releases the hold on definite rejection, and reconciles admitted echoes after expiry or a worker interruption. An exact signed Messenger echo can identify a service send after an ambiguous provider outcome. The attempt remains `delivery_unknown` and is never retried automatically. Unmatched staff echoes still pause the bot.

PR #48 records the first deferral time and count on the intent and emits a separate aggregate worker count. Tests cover retention, the service window, active review, mixed daily and rolling limits, weighted reservations, and repeated deferral. A temporary contact limit by itself produces no notification. Terminal escalation and operator review follow the existing outbound policy.

The sensitive-text gate accepts contextual Unicode and narrowly scoped questions about credential files and incident evidence. Regression controls still block supplied test material appended to those questions.

## Validation

The local Windows runner used Node `v24.19.0`, npm `11.17.0`, and Vitest `4.1.12`.

| Command | Outcome |
| --- | --- |
| `npm ci --prefer-offline` | Clean install and a zero-finding audit. |
| `npm run validate:phase0`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build` | Passed. |
| `npm audit --omit=dev --audit-level=high`, `npm audit --audit-level=high`, `node scripts/verify-security-policy.ts` | Both audits reported zero findings. The heuristic policy check passed. |
| `npm test -- tests/sensitive-data-gate.test.ts tests/reply-decision-service.test.ts tests/model-reply-service.test.ts tests/outbound-worker.test.ts tests/app.test.ts tests/admin-app.test.ts tests/website-import.test.ts` | 157 passed. |
| `docker compose --project-name fcd-audit-outbound-restart-1211 --file infra/compose.test.yml run --rm runner npm run test:integration -- tests/integration/postgres-outbound-echo-correlation.test.ts tests/integration/postgres-outbound-work-store.test.ts tests/integration/postgres-outbound-flow.test.ts tests/integration/postgres-runtime-grants.test.ts tests/integration/postgres-receipt-store.test.ts tests/integration/migrations.test.ts` | 155 passed and 1 skipped on the outbound branch. |
| `docker compose --project-name fcd-audit-review-restore-1211 --file infra/compose.test.yml --file <local-overrides> run --rm runner npm run test:integration -- tests/integration/postgres-forward-migration.test.ts tests/integration/postgres-restore-bindings.test.ts` | 34 passed after updating current-schema fixtures and targeting migration 16 directly. |
| `docker compose --project-name fcd-audit-review-final-1211 --file infra/compose.test.yml --file <local-overrides> run --rm runner npm run test:integration` | 664 passed, 59 skipped across 63 files. |
| `npm test -- --maxWorkers=2 --testTimeout=15000 --retry=1 --reporter=default` | 2,392 passed, 463 skipped, and 4 failed on Windows. Three process-reaping tests returned `test_child_reap_unconfirmed`. One promotion metadata test timed out. |
| `npm test -- --maxWorkers=1 --testTimeout=15000 --retry=1 --reporter=default` | 2,396 passed, 463 skipped, and zero failures across 148 files. 2 process cleanup cases passed on retry. |

The non-blocking UI source check found zero items. The SEO source check reported existing `SEO-ROBOTS-001` and `SEO-ROBOTS-002` header findings. The PR handoff structure check passed with a synthetic draft PR event.

The local Compose override selects `fcd-audit-review-integration:local` for the test runner. The PostgreSQL network and fixtures are local and synthetic.

## Scope

This change follows [P5-002 and P5-005](../TODO.md#phase-5--outbound-messaging) and the [outbound worker runbook](../operations/outbound-worker.md). Local tests establish receipt, reply decision, deferral, retry, correlation, and takeover behavior with synthetic events. Current Meta delivery, provider quotas, and the rest of the Phase 7 acceptance matrix remain pending. The audit also identifies separate work on missed secret formats and stale-event handling.

| GitHub item | Observed status and local disposition |
| --- | --- |
| [PR #48](https://github.com/thefastcyberdefense/fcd-support/pull/48) | Exact published head `b4eb21aed5823d9e22ba23e34ca70f91c9aaae21` had 18 passing checks. The local follow-up adds evidence, deadline coverage, and operational guidance. |
| [PR #49](https://github.com/thefastcyberdefense/fcd-support/pull/49) | Exact head `30db9590c570a3a6bcd9d9dba9114a701a7d1f4f` had 15 failures and 3 successes. TypeScript 7 fails the installed ESLint peer range. Vitest 5 also attempts a write in the read-only Linux runner during startup. The local candidate keeps TypeScript 6 and paired Vitest 4, and updates the compatible lint and security dependencies. |
| [PR #51](https://github.com/thefastcyberdefense/fcd-support/pull/51) | Exact head `1d1336eeb1ed7d80ef18f08d97136e883cecedef` had 3 failures and 15 successes. The blocking production audit failed. The candidate applies the runtime package changes with patched transitive dependencies. |
| [PR #52](https://github.com/thefastcyberdefense/fcd-support/pull/52) | Exact head `b6d6b7b7af79461637ff489b7e7e0a493c06b0a2` had 3 failures and 17 successes. The blocking production audit failed. The exact SHA-pinned `setup-node` upgrade is included. |
| Dependabot alerts #44, #46, #47, #48 | The combined lockfile resolves the reviewed `minimatch` and `glob` findings plus the development-only `cross-spawn` advisory found by npm. |
| CodeQL alerts #1–#6 and #8–#12 | The candidate limits private login and public webhook traffic, uses a real HTML parser for website imports, validates restore filenames with a fixed expression and literal prefix, and cleans up the test-harness findings. A GitHub rescan is pending. |

The three Dependabot PR bodies also failed the repository's handoff check. This document can serve as the local review handoff. GitHub PRs and alerts were read without editing, merging, or dismissing them.

## Rollback and approval

Before a private test rollout, approve the exact source candidate, backup and forward-migration steps for `000020` and `000021`, and a rollback that preserves deferral evidence. Use the existing recovery fence and an approved application rollback procedure. The down migrations remove these columns, so a schema downgrade requires a separate reviewed recovery decision.

Verify the refreshed WhatsApp test binding and quota before requesting send approval. Confirm the dedicated Messenger test Page and its webhook subscription separately. The candidate keeps the existing public webhook paths and private admin and Inbox boundary.
