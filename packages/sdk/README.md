# @infrahq/sdk

TypeScript SDK for [InfraHQ](https://infrahq.org). No dependencies. Runs on Node 20 or later and on Bun.

```bash
npm install @infrahq/sdk
```

## The Forge client

`Forge` is a TypeScript port of `laravel/forge-sdk` v4, for InfraHQ's Laravel Forge compatible
API. Method names, argument order, resource properties and exceptions are the same as in the PHP
SDK; methods return promises.

```ts
import { Forge } from '@infrahq/sdk'

const forge = new Forge(process.env.INFRAHQ_TOKEN, {
  baseUrl: 'https://your-infrahq.example/api/forge',
})

const servers = await forge.servers('my-workspace')
for await (const server of servers.lazy())
  console.log(server.id, server.name, server.ipAddress)

const site = await forge.createSite('my-workspace', 12, { type: 'laravel', name: 'example.com' })
await forge.createDeployment('my-workspace', 12, site.id)
```

- Lists return a `CursorPaginator`: `items()`, `hasMorePages()`, `nextPage()`, `lazy()`.
- Errors are `ValidationException`, `NotFoundException`, `ForbiddenException`,
  `FailedActionException`, `RateLimitExceededException` and `TimeoutException`. Each error
  from a response also carries its `status` and `body`.
- A redirect is reported, not followed: following it would send the request on without its
  token, or as a GET.
- The token is kept in a private field, so a resource or client passed to `JSON.stringify` or
  `console.log` does not carry it.
- Pass `baseUrl`: the address of your own InfraHQ, ending in `/api/forge`.
- The resource classes are also at `@infrahq/sdk/forge`.

## The InfraHQ client and webhooks

```ts
import { InfraHqClient, verifyStandardWebhookV2Signature } from '@infrahq/sdk'

const infrahq = new InfraHqClient({ baseUrl: 'https://your-infrahq.example', apiKey: process.env.INFRAHQ_TOKEN })
const health = await infrahq.request('/api/health')
```

`verifyStandardWebhookV2Signature` checks a Standard Webhooks v2 signature on a delivery from
InfraHQ.

## More

The full description of the Forge compatibility, including where it differs from Forge, is in
[docs/forge-compatibility.md](https://github.com/hqorgs/infrahq/blob/main/docs/forge-compatibility.md).

MIT licensed. `LICENSE` also carries the notice of `laravel/forge-sdk`, which the Forge client
is a port of.
