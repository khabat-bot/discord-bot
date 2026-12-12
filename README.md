# brooskie — Discord bot

The live bot is a **Cloudflare Worker** in [`worker/`](worker/). Discord sends it
slash commands over HTTPS, so there is no process to keep running — it wakes for a
few milliseconds per command and sleeps. Free plan, no card.

| | |
|---|---|
| Worker | https://brooskie.kawar.workers.dev |
| Health check | https://brooskie.kawar.workers.dev/api/health |
| Discord app | `brooskie` — id `1557791312068218918` |
| Interactions endpoint | `https://brooskie.kawar.workers.dev/` |

## Commands

| Command | Reply |
|---|---|
| `/ping` | Pong — the Worker is up. |
| `/hello` | Greets whoever ran it |
| `/roll dice:2d20` | Dice roll, up to 20 dice and 1000 sides |
| `/serverinfo` | Server name, member count, creation date |
| `/greet name:kawar` | Hello, kawar! |
| `/67` | son 😭🥀🥀 |
| `/ask` | Ask the AI a question (Workers AI, glm-4.7-flash) |
| `/private` | "this aint no state property, this private property" + GIF |

Commands are registered **globally**, so Discord can take up to an hour to show
them the first time.

## Add the bot to a server

```
https://discord.com/api/oauth2/authorize?client_id=1557791312068218918&scope=bot%20applications.commands&permissions=2048
```

`permissions=2048` is Send Messages only.

## Deploying changes

Edit `worker/worker.js`, then read [`worker/DEPLOY.md`](worker/DEPLOY.md). The one
trap: uploading a script through the Cloudflare API **replaces the whole bindings
list**, so every deploy must send all four variables or Discord will say the bot
"didn't respond in time".

## What this repo does not do

No reading of normal chat messages, no auto-mod, no music, no presence. Those need
a persistent gateway connection. The root files (`index.js`, `deploy-command.js`,
`package.json`) are the **old discord.js gateway version** and are not deployed —
kept only for reference.
