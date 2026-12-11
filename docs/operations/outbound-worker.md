# Outbound Worker Operations Contract

Status: Implemented in Phase 6 runtime packaging; entrypoint and worker service
remain disabled in `--mode private-disabled` until Phase 7 authorizes live
Meta test assets.

## Preconditions

Do not enable outbound processing until Phase 6 packaging and private operations
gates pass, Phase 7 authorizes the exact Meta test number/assets, and the runtime
receives protected credentials. The worker requires private PostgreSQL access
and outbound HTTPS to the approved Meta host only. It must not join the public
ingress network or expose any host or HTTP route.

Before enablement, verify the exact approved revision, migration state, one
active reviewed policy, reviewed account-scoped templates, protected deployment
bounds, private health/alert path, manual coverage, and an explicit rollback plan.
Never print credentials or inspect their values for evidence.

## Start And Stop

In Phase 6, the worker entrypoint is implemented in `dist/worker-main.js outbound`
(along with `reply` and `notification` roles). The worker container runs as non-root
user `1000:1000` (while PostgreSQL uses dedicated user `999:999`), with a read-only
root filesystem (`read_only: true`), all Linux capabilities dropped (`cap_drop: [ALL]`),
`no-new-privileges: true`, explicit CPU/memory/PIDs limits, health checks, and
attachment only to its dedicated internal database bridge `outbound_data` and ordinary
NAT `provider_egress` in `infra/compose.runtime.yml`. It has no ingress network attachment,
publishes no host ports, and joins neither the optional model overlay nor the
notification network.

The start procedure enables claiming only after PostgreSQL readiness checks pass.
The stop procedure relies on the owning controllers' internal controlled drain
(`scripts/operations-drain.sh`): it halts new job claims, allows in-flight calls
to complete within their configured timeout, and then terminates. Terminating after
`dispatch_started` is safe from duplicate sending: lease recovery transitions the
attempt to `delivery_unknown` rather than blindly re-dispatching.

## Lease Recovery

Run bounded lease expiry only from the private worker role. Expired leased work
with no dispatch-started attempt can return to pending; an authorized attempt is
closed as abandoned before dispatch. A dispatch-started attempt becomes
delivery unknown and creates one content-free escalation. Never manually change
intent/attempt rows or requeue an unknown delivery.

## Temporary Deferral

When an eligible reply reaches a rolling 15-minute contact limit or a
one-minute channel-account or global limit, the worker returns it to pending
until the latest applicable slot opens. This does not start an attempt or
reserve quota. A daily cap, or a wake time that would miss the retention,
active-client review, or provider response window, ends the intent with
`limit_exhausted`. Wake-up repeats every eligibility and quota check, including
human takeover and privacy. Providers' definite rejections continue to follow
their separate bounded retry policy.

PostgreSQL stores the first temporary rate-limit deferral time and count on the
intent alongside its pending wake time. The worker records the aggregate
`outbound_rate_deferred` count separately from its general deferred counter.
Use the count, stage, and time for private diagnosis. Old records start at zero
and cannot reconstruct prior deferrals. A deferral alone does not notify a
human. Existing escalations still apply to terminal outcomes.

## Messenger Echo Holds

Support intents can enter the queue while another Messenger send waits for an
echo. Authorization defers behind a hold before reserving quota. At dispatch,
a concurrent hold returns the second intent to pending without transport.
The outbound claim loop closes expired holds and revisits pending echoes,
including after an interruption between closing a hold and applying its echo.
A definite rejection releases its hold before the normal retry can proceed.

Only a signed echo carrying the exact opaque Messenger attempt reference in
its provider metadata can establish a self echo after an ambiguous provider
result. The reference is scoped to the account and conversation, and it is
discarded with erased content. Confirmed provider message IDs also correlate
self echoes. Missing evidence preserves the human-pause behavior. An
ambiguous delivery remains `delivery_unknown` for operator review.

The local test candidate adds schema revisions `000020` and `000021`. Review
forward migration, rollback compatibility, and retained audit evidence before
authorizing any host rollout.

## Unknown-Delivery Review

An operator reviews only the internal intent/attempt reference, channel enum,
timestamps, closed outcome/reason, and aggregate status evidence. Do not expose
message content, recipient, provider message ID, request/response body, token,
or provider error detail in alerts or tickets. Resolve through an approved
human workflow; never trigger an automatic resend. If a later signed delivery
or read status arrives, PostgreSQL may correct the projection monotonically.

## Privacy And Retention Operations

Deletion, marketing opt-out, and retention run through their authoritative
commands, not ad-hoc SQL. They cancel eligible work in the same transaction,
preserve append-only content-free evidence, and never recall an already accepted
provider message. Re-opt-in creates new consent authority only; it cannot revive
a canceled intent.

## Aggregate Monitoring

Phase 6 monitoring may report counts and age distributions for pending/leased,
lease expiry, provider accepted, delivery unknown, terminal failure,
cancellation reason, rate denial, status progression, and open escalation.
Logs and alerts must exclude content, raw/external identity, provider message
ID, URL/query, headers, credentials, payloads, and exception detail.

Stop claiming and use manual Business Suite coverage if policy authority is
missing/ambiguous, PostgreSQL is unavailable, sanitized alerting is unavailable,
provider behavior is uncertain, or a privacy/takeover invariant fails.
