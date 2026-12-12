# brooskie — Discord bot, deployed and live

**Status: running.** Deployed 2026-12-12 to Cloudflare Workers free plan. No card on file.

| What | Where |
|---|---|
| Worker | `brooskie` on account `67bbc7c2065644dad10ccb70d7a70f95` |
| URL | https://brooskie.kawar.workers.dev |
| Health check | https://brooskie.kawar.workers.dev/api/health |
| Discord app | **brooskie** (id `1557791312068218918`) |
| Interactions endpoint | `https://brooskie.kawar.workers.dev/` — validated by Discord |
| Slash commands | `/ping` `/hello` `/roll` `/serverinfo` `/greet` `/67` — registered globally |

## Add the bot to your server

Open this and pick your server:

https://discord.com/api/oauth2/authorize?client_id=1557791312068218918&scope=bot%20applications.commands&permissions=2048

`permissions=2048` is Send Messages only — nothing else. Change it if you ever
want more, for example `326417514496` for read-message-history.

Global slash commands can take **up to an hour** to appear the first time. If you
want them instantly, invite the bot to a server first, then register guild-scoped
commands instead (same PUT, path `/applications/{id}/guilds/{guild_id}/commands`).

## What the commands do

- `/ping` → "Pong — the Worker is up."
- `/hello` → greets the person who ran it
- `/roll dice:2d20` → real dice; caps at 20 dice, 1000 sides
- `/serverinfo` → server name, member count, creation date (REST call to Discord)

## Changing things

**Edit the code:** edit `worker.js`, then redeploy with the same API call (the
bindings must be re-sent every time, or the secrets are wiped):

```bash
curl -X PUT "https://api.cloudflare.com/client/v4/accounts/67bbc7c2065644dad10ccb70d7a70f95/workers/scripts/brooskie" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -F "metadata=@meta.json;type=application/json" \
  -F "worker.js=@worker.js;type=application/javascript+module"
```

Easier: `dash.cloudflare.com` → Workers & Pages → **brooskie** → Edit code → Deploy.
Secrets stay put when you deploy from the dashboard.

**Or just ask me** — I have the token and can redeploy.

Secrets currently set: `DISCORD_BOT_TOKEN`, `REGISTER_KEY` (both `secret_text`),
plus plain vars `DISCORD_APP_ID`, `DISCORD_PUBLIC_KEY`.

## Optional: scheduled messages

1. Add a var `DISCORD_CHANNEL_ID` (right-click a channel → Copy Channel ID, needs
   Developer Mode on).
2. Add a cron trigger, e.g. `0 9 * * *` for 09:00 daily:

```bash
curl -X PUT "https://api.cloudflare.com/client/v4/accounts/67bbc7c2065644dad10ccb70d7a70f95/workers/scripts/brooskie/schedules" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" \
  --data '{"crons":["0 9 * * *"]}'
```

Up to 5 cron triggers free. Times are UTC.

## Free-plan limits (why this costs nothing)

- 100,000 requests/day, 10 ms CPU per request, 128 MB memory
- 5 cron triggers, HTTPS and `*.workers.dev` included
- No card, no expiry, no trial clock

## What this design cannot do

No gateway connection means: no reading normal chat messages, no auto-mod, no
music, no presence/status, no reaction triggers. Only slash commands, buttons and
modals. For those you need a real 24/7 host — a cardless option is needed since
there's no card: prepaid card, crypto host, or a paid-free panel.

## Security

- Token lives only in the Worker's encrypted secrets — never in this file, never
  in chat.
- The Worker rejects any request whose Ed25519 signature doesn't verify with
  Discord's public key (`401`), tested with a forged signature.
- If the Discord token ever leaks: Developer Portal → Bot → **Reset Token**, then
  update the secret and redeploy.
- The Cloudflare API token is scoped to Workers only and expires 2027-01-11.
  Revoke it at `dash.cloudflare.com/profile/api-tokens` whenever you like — the
  bot keeps running without it.

---

## The GitHub repo (khabat-bot/discord-bot) vs this Worker

Your repo is a **discord.js gateway bot**. It connects to Discord over a
persistent websocket, so it can read normal chat messages and keep state in a
local file. This Worker is an **interactions bot**: Discord pushes slash
commands to it over HTTPS, so it only exists for a few milliseconds per command.

| Repo feature | Works on this Worker? |
|---|---|
| `/ping`, `/greet name`, `/67` | ✅ ported 2026-12-12 |
| `!ping` text command | ❌ needs to read messages (gateway) |
| saves image links from `#images` to `imageUrls.json` | ❌ gateway + disk (and a file would be wiped on every redeploy/restart anyway) |

To run the repo **as-is** you need a host that keeps a Node process alive 24/7.
The repo's own pitfalls to fix before you do:

1. `imageUrls.json` is a local file — on any free panel/Render/Railway container
   it dies with the container. Move it to a Discord channel, GitHub, or KV.
2. Call `client.login()` inside a `client.once('ready')` never; it is at the end
   of the file, which is correct — but the two separate `messageCreate` handlers
   are fragile; merge them into one.
3. `deploy-command.js` needs `CLIENT_ID` and `GUILD_ID` in `.env` alongside
   `DISCORD_TOKEN`.
4. `.gitignore` already excludes `.env` — keep it that way. Never commit a token.

---

## Troubleshooting: "brooskie didn't respond in time"

Symptom: commands appear when you type `/`, but the bot replies that it didn't
respond in time. Cause: the Worker is answering `401 invalid request signature`.

Check the bindings, in this order:

```bash
# 1. Are all four variables present?
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/brooskie/settings" \
  | python3 -c "import json,sys;[print(b['name'],b['type']) for b in json.load(sys.stdin)['result']['bindings']]"
```

All four must be there: `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`,
`DISCORD_BOT_TOKEN`, `REGISTER_KEY`.

**Gotcha that caused this outage (2026-12-12):** uploading a new script version
via the API replaces the *whole* binding list. A redeploy that lists only the
secrets silently deletes the plain-text variables, so the public key vanishes
and every signature check fails. Always send all four in `bindings`.

**Recovering the public key without the dashboard** — Discord exposes it to the
bot token, no login needed:

```bash
curl -s -H "Authorization: Bot $DISCORD_BOT_TOKEN" \
  https://discord.com/api/v10/oauth2/applications/@me | python3 -c "import json,sys;print(json.load(sys.stdin)['verify_key'])"
```

That 64-hex `verify_key` is exactly the Developer Portal's "Public Key".

**Duplicated commands** (each command shown twice) means it is registered both
globally and guild-scoped. Keep one:

```bash
# keep global, drop the guild copies
curl -X PUT "https://discord.com/api/v10/applications/$APP/guilds/$G/commands" \
  -H "Authorization: Bot $DISCORD_BOT_TOKEN" -H "Content-Type: application/json" -d '[]'
```

`/register` needs the key stored in `.register-key` in this folder.

**Live debugging** is the fastest way to see what Discord actually gets:

```bash
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler@3 tail brooskie --format json
```

200 = good, 401 = signature/key problem, 500 = code threw.

---

## How the /private GIF is wired

The GIF is referenced by its direct CDN URL, held in `PRIVATE_GIF` near the
command list, and returned as an embed image:

```js
embeds: [{ image: { url: PRIVATE_GIF }, color: 0x2b2d31 }]
```

Klipy's page URL is JS-rendered behind a Cloudflare bot challenge, so scraping it
with a normal user agent returns 403. Two things that do work:

- `curl -A "Discordbot/2.0" <page>` returns the HTML, and its `og:image` /
  `og:video` tags hold the real media URLs on `static2.klipy.com`.
- The CDN itself serves the file to anyone, with `content-type: image/gif`.

To swap the GIF, change the one constant and redeploy (remembering all four
bindings). Keep the file under 8 MB or Discord won't load it.

---

## AI: /ask

`/ask prompt:<question>` answers with `@cf/meta/llama-3.3-70b-instruct-fp8-fast` through the
Workers AI binding (`env.AI`). No API key, no card — it runs on the same
Cloudflare account. Free plan: 10,000 Neurons/day, roughly 1,000 short answers.

### Two things that will bite you

**1. Discord's 3-second deadline.** An LLM takes longer, so `/ask` answers
immediately with `{"type": 5}` (deferred — Discord shows "thinking…") and does
the work in `ctx.waitUntil()`, then edits the original message:

```
PATCH /webhooks/{DISCORD_APP_ID}/{interaction.token}/messages/@original
```

A plain `type: 4` response here always produces "didn't respond in time".

**2. glm-4.7-flash is a reasoning model.** It returns OpenAI-shaped output
(`choices[0].message.content`), not `{response}`. With a small `max_tokens` it
spends the entire budget on `reasoning_content` and returns `content: null`.
Keep `max_tokens` at 1000 and fall back to `reasoning_content` if content is
empty. Verified live: ~2.9 s, ~9.8 Neurons per answer.

### Model choice (benchmarked on this account, 2026-12-12)

| Model | Latency | Result |
|---|---|---|
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | **0.6-1.9 s** | complete answers every run — **in use** |
| `@cf/google/gemma-4-26b-a4b-it` | 2.8-11 s | empty reply ~half the time |
| `@cf/zai-org/glm-4.7-flash` | 2.9-17.7 s | empty reply ~1 in 3 |
| `@cf/meta/llama-3.1-8b-instruct-fp8` | — | **deprecated** (5028) |
| `@cf/nvidia/nemotron-3-120b-a12b` | — | **deprecated** (5028) |

Lesson: Cloudflare's "available on free plan" list includes retired models, and
the bigger reasoning models look attractive but intermittently return nothing.
Always benchmark before trusting a model name from the docs.

Cost: 1.8-8.7 Neurons per answer, so the 10,000/day free allowance is roughly
1,000-2,000 answers a day.

Paid-only since July 2026 (403 on free): `@cf/moonshotai/kimi-k2.6`,
`kimi-k2.7-code`, `@cf/zai-org/glm-5.2`.

Diagnostics: `GET /api/ai-check?key=REGISTER_KEY` runs a real inference and
returns latency, Neuron cost and the raw response.

### Deploying: use the token from the environment

Uploading with a literal/placeholder token in the `Authorization` header fails
with `9106 Authentication failed (status: 400)`, which looks like flakiness but
is not. Always expand the real variable:

```bash
-H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"
```

The API replaces the whole binding list on every upload, so all five must be
sent: `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, `DISCORD_BOT_TOKEN`,
`REGISTER_KEY`, and `{"type":"ai","name":"AI"}`.
