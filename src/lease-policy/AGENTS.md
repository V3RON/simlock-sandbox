# Lease policy

Does: what the CLI and MCP share — the client-side renew timer (renew at a third of the TTL) and the slim hint's category list (`slimCategoriesOff`, never throws, waits at most 2 s).

## Rules

- Call `stop()` before releasing, so a renew never races the release.
- `UNKNOWN_LEASE`, `FORBIDDEN` or a passed deadline ends it: `onLeaseGone` once. Any other failure goes to `onError` and is retried.
- Not exported from `simlock/client` or `simlock/admin`.
