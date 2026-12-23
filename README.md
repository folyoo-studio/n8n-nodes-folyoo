# n8n-nodes-folyoo

n8n community nodes for the Folyoo phone assistant: start a workflow after every finished call, and read calls and
requests. The package has no runtime dependencies; `n8n-workflow` is a peer dependency that n8n provides.

## Installation

For a self-hosted n8n only, until n8n has verified the package: open **Settings**, **Community nodes**, **Install** and
enter `n8n-nodes-folyoo`.

## Credential: Folyoo API

- **API Key**: a key from the Folyoo portal (Integrationen, "Für Technik-Profis"). It starts with `fyk_` and is sent as
  `Authorization: Bearer`. For the Folyoo Trigger, tick "Darf Webhooks anlegen" when you create the key.
- **Base URL**: `https://voice.folyoo.com`. Leave it unless Folyoo gives you another one.

The connection test reads `GET /v1/company`.

## Folyoo Trigger

Activating the workflow subscribes the node's webhook URL to the `call.completed` event, and deactivating removes the
subscription. n8n's test URL and production URL each get their own subscription. A subscription that Folyoo reports as
broken is replaced on the next activation; events Folyoo held for it are dropped.

n8n needs a public https address: Folyoo sends to no other. On your own server set `N8N_WEBHOOK_URL` (n8n 2.30.0 or
later; before that `WEBHOOK_URL`, which newer versions still accept but call deprecated since 2.35.0).
With `WEBHOOK_URL` alone the test URL can stay at the editor's address, which Folyoo may not reach.

Every delivery is checked the way Standard Webhooks describes: an HMAC-SHA256 `v1,` signature made with the
subscription's secret, and a timestamp no more than 5 minutes off. During a secret rotation the delivery carries two
signatures, and either one is enough. A delivery that fails the check gets 401 and starts nothing.

The workflow receives the event exactly as Folyoo sends it:

```json
{
  "id": "evt_...",
  "type": "call.completed",
  "version": 1,
  "occurredAt": "2026-12-19T10:15:00.000Z",
  "data": { "call": { "id": "...", "outcome": "message", "...": "..." }, "requests": [{ "id": "...", "kind": "message", "...": "..." }] }
}
```

A retried delivery has the same `id`. Deduplicate on it when a duplicate would matter.

Folyoo emails the company the first time a key subscribes a URL on a given host. Later subscriptions by the same key to
the same host are logged, but no email is sent.

## Folyoo

- **Get**: one call or one request by its ID.
- **Get Many**: calls or requests, newest first. Optionally filter by **Since** and, for requests, by **Kind**. Without
  **Return All** it stops at **Limit**. **Since** takes a date (`2026-12-19`) or a date and time
  (`2026-12-19T10:15`, with or without `Z` or `+01:00`); without a time zone it is read in the workflow's.

## Development

```sh
npm ci --ignore-scripts
npm test       # build, typecheck the tests, run them with node:test
npm run lint   # n8n's own rules for community nodes
```

This repository is exported from Folyoo's main repository. Please open an issue instead of a pull request: a change is
made there and exported again.

## Releases

Pushing a version tag (`0.1.0`) runs `.github/workflows/publish.yml`: one job lints, tests and packs, a second one
publishes that package to npm with a provenance statement.

The owner of the repository sets two things in its settings before the first tag:

- the environment `npm` with a required reviewer, so nothing is published before a person approves it, and with version
  tags as the only refs that may use it;
- a tag rule that lets only the owner create, move or delete version tags.

npm's trusted publisher for the package names the workflow `publish.yml` and the environment `npm`.

## License

[MIT](LICENSE)
