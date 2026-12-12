// Discord bot on Cloudflare Workers — free plan, no credit card.
//
// Uses Discord's INTERACTIONS endpoint (HTTP webhook), not the gateway, so it
// needs no always-on process. Slash commands work; cron triggers can post
// messages proactively via Discord's REST API.
//
// Environment variables to set in the Worker dashboard:
//   DISCORD_PUBLIC_KEY   (General Information -> Public Key, 64 hex chars)
//   DISCORD_APP_ID       (General Information -> Application ID)
//   DISCORD_BOT_TOKEN    (Bot -> Token — mark as a Secret!)
//   REGISTER_KEY         (any password you invent, protects /register)
//   DISCORD_CHANNEL_ID   (optional, for cron posts)

const enc = new TextEncoder();

/* ---------- helpers ---------- */

function hexToBytes(hex) {
  const clean = (hex || '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Discord signs every request with Ed25519. Verified requests only — otherwise
// anyone could pretend to be Discord and make your bot post things.
// Returns the raw body when the signature is good, null when it is not, and
// throws a labelled Error when the runtime refuses Ed25519 entirely.
async function verify(request, publicKeyHex) {
  const sig = request.headers.get('X-Signature-Ed25519');
  const ts = request.headers.get('X-Signature-Timestamp');
  if (!sig || !ts) return null;

  // A valid Ed25519 signature is always 64 bytes = 128 hex chars. Anything else
  // is junk (bots probing the endpoint), so reject it as a bad signature rather
  // than letting the crypto layer throw.
  if (!/^[0-9a-f]{128}$/i.test(sig.trim())) return null;
  if (!/^[0-9a-f]{64}$/i.test((publicKeyHex || '').trim())) return null;

  const body = await request.text();
  const msg = enc.encode(ts + body);
  const sigBytes = hexToBytes(sig);
  const keyBytes = hexToBytes(publicKeyHex);
  let lastError = null;

  // Cloudflare exposes Ed25519 as "Ed25519" or "NODE-ED25519" depending on the
  // runtime version; try both so the same file works either way.
  for (const alg of ['Ed25519', 'NODE-ED25519']) {
    let key;
    try {
      key = await crypto.subtle.importKey(
        'raw',
        keyBytes,
        { name: alg, namedCurve: alg },
        false,
        ['verify']
      );
    } catch (e) {
      lastError = e; // this runtime does not know the algorithm name
      continue;
    }
    try {
      const ok = await crypto.subtle.verify({ name: alg }, key, sigBytes, msg);
      return ok ? body : null; // verified, or a wrong-but-well-formed signature
    } catch (e) {
      return null; // malformed for this algorithm -> treat as invalid
    }
  }
  throw new Error('Ed25519 unavailable: ' + (lastError && lastError.message));
}

async function discordRest(env, method, path, payload) {
  const res = await fetch('https://discord.com/api/v10' + path, {
    method,
    headers: {
      authorization: 'Bot ' + env.DISCORD_BOT_TOKEN,
      'content-type': 'application/json',
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text };
}

/* ---------- AI (/ask) ---------- */

// Benchmarked live on this account: 1.6-1.9s, complete answers, never empty.
// glm-4.7-flash and gemma-4-26b-a4b-it are reasoning models and sometimes burn
// the whole token budget on reasoning and return null content (up to 17s).
const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

// Finish a deferred interaction: edit the original "thinking..." message.
async function editOriginal(env, token, content) {
  const res = await fetch(
    `https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${token}/messages/@original`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content }),
    }
  );
  return res.status;
}

async function answerWithAI(env, interaction) {
  const token = interaction.token;
  const opt = (interaction.data.options || []).find((o) => o.name === 'prompt');
  const prompt = String(opt?.value ?? '').slice(0, 1000).trim();
  if (!prompt) return editOriginal(env, token, 'Ask me something first.');

  if (!env.AI) {
    return editOriginal(env, token, 'AI binding is missing on this deploy.');
  }

  try {
    const r = await env.AI.run(AI_MODEL, {
      messages: [
        {
          role: 'system',
          content:
            'You are brooskie, a Discord bot. Answer in under 120 words, plainly, no preamble. Skip heavy markdown.',
        },
        { role: 'user', content: prompt },
      ],
      max_tokens: 1000,
      temperature: 0.7,
    });
    // glm-4.7-flash is a reasoning model: it answers in OpenAI shape, and if the
    // token budget runs out mid-reasoning, content comes back null.
    const msg = r?.choices?.[0]?.message ?? {};
    let text = msg.content ?? r?.response ?? r?.result?.response ?? '';
    if (!text && msg.reasoning_content) text = String(msg.reasoning_content).trim();
    const out = String(text).trim().slice(0, 1900) || 'The model returned an empty reply.';
    await editOriginal(env, token, out);
  } catch (e) {
    await editOriginal(env, token, 'AI call failed: ' + String(e?.message || e).slice(0, 200));
  }
}

/* ---------- slash commands ---------- */

const COMMANDS = [
  { name: 'ping', description: 'Check the bot is alive' },
  { name: 'hello', description: 'Say hi to the bot' },
  {
    name: 'roll',
    description: 'Roll dice, e.g. 2d20',
    options: [
      {
        name: 'dice',
        description: 'Format NdM, default 1d6',
        type: 3,
        required: false,
      },
    ],
  },
  { name: 'serverinfo', description: 'Show basic info about this server' },
  // --- ported from github.com/khabat-bot/discord-bot ---
  {
    name: 'greet',
    description: 'Greets a user',
    options: [
      { name: 'name', description: 'Name to greet', type: 3, required: true },
    ],
  },
  { name: '67', description: 'sonion 👶🧅' },
  { name: 'private', description: 'Private property' },
  {
    name: 'ask',
    description: 'Ask the AI a question',
    options: [
      { name: 'prompt', description: 'What do you want to ask?', type: 3, required: true },
    ],
  },
];

// The /private GIF, hosted on klipy's CDN. Discord renders this inside an embed.
const PRIVATE_GIF =
  'https://static2.klipy.com/ii/4493325008d34b7bf8cd6813cd5c1619/78/f6/sa7EaC3qXvk9Ad2xDT7.gif';

function roll(spec) {
  const m = /^(\d{1,2})d(\d{1,4})$/i.exec((spec || '1d6').trim());
  if (!m) return null;
  const n = Math.min(parseInt(m[1], 10), 20);
  const sides = Math.min(parseInt(m[2], 10), 1000);
  if (n < 1 || sides < 2) return null;
  const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * sides));
  return { rolls, total: rolls.reduce((a, b) => a + b, 0), n, sides };
}

async function handleCommand(env, interaction) {
  const name = interaction.data.name;
  const guildId = interaction.guild_id;

  if (name === 'ping') {
    return { type: 4, data: { content: 'Pong — the Worker is up.' } };
  }

  if (name === 'hello') {
    const who =
      interaction.member?.user?.username ?? interaction.user?.username ?? 'friend';
    return { type: 4, data: { content: `Hi ${who}! Bot online and card-free.` } };
  }

  if (name === 'roll') {
    const opt = (interaction.data.options || []).find((o) => o.name === 'dice');
    const r = roll(opt?.value);
    if (!r) {
      return {
        type: 4,
        data: { content: 'Use a format like `1d6`, `2d20` or `3d8`.', flags: 64 },
      };
    }
    return {
      type: 4,
      data: { content: `🎲 ${r.n}d${r.sides}: [${r.rolls.join(', ')}] → **${r.total}**` },
    };
  }

  if (name === 'serverinfo') {
    if (!guildId) return { type: 4, data: { content: 'Server-only command.', flags: 64 } };
    const res = await discordRest(env, 'GET', `/guilds/${guildId}?with_counts=true`);
    if (res.status !== 200) {
      return { type: 4, data: { content: 'Could not fetch server info.', flags: 64 } };
    }
    const g = JSON.parse(res.body);
    const created = Number(BigInt(g.id) >> 22n) + 1420070400000;
    return {
      type: 4,
      data: {
        content: `**${g.name}**\nMembers: ${
          g.approximate_member_count ?? '?'
        }\nCreated: <t:${Math.floor(created / 1000)}:D>`,
      },
    };
  }

  // --- ported from github.com/khabat-bot/discord-bot ---
  if (name === 'greet') {
    const opt = (interaction.data.options || []).find((o) => o.name === 'name');
    const who = (opt?.value ?? '').toString().slice(0, 80);
    if (!who) return { type: 4, data: { content: 'Give me a name.', flags: 64 } };
    return { type: 4, data: { content: `Hello, ${who}!` } };
  }

  if (name === '67') {
    return { type: 4, data: { content: 'son 😭🥀🥀' } };
  }

  if (name === 'private') {
    return {
      type: 4,
      data: {
        content: 'this aint no state property, this private property',
        embeds: [
          {
            image: { url: PRIVATE_GIF },
            color: 0x2b2d31,
          },
        ],
      },
    };
  }

  return { type: 4, data: { content: 'Unknown command.', flags: 64 } };
}

/* ---------- entrypoint ---------- */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // For you, not for Discord.
    if (url.pathname === '/api/health') {
      return json({ ok: true, time: new Date().toISOString() });
    }

    // Live check that the AI binding works. Key-protected.
    if (url.pathname === '/api/ai-check') {
      if (!env.REGISTER_KEY || url.searchParams.get('key') !== env.REGISTER_KEY) {
        return json({ error: 'bad key' }, 403);
      }
      if (!env.AI) return json({ ai: false, error: 'no AI binding on this deploy' }, 500);
      const t0 = Date.now();
      try {
        const q = url.searchParams.get('q') || 'Reply with just: OK';
        const m = url.searchParams.get('model');
        const model = m && m.startsWith('@cf/') ? m : AI_MODEL;
        const r = await env.AI.run(model, {
          messages: [{ role: 'user', content: q }],
          max_tokens: Number(url.searchParams.get('max') || 600),
        });
        return json({ ai: true, ms: Date.now() - t0, raw: r });
      } catch (e) {
        return json({ ai: false, ms: Date.now() - t0, error: String(e?.message || e) }, 500);
      }
    }

    // One-time command registration: /register?key=YOUR_REGISTER_KEY
    if (url.pathname === '/register') {
      if (!env.REGISTER_KEY || url.searchParams.get('key') !== env.REGISTER_KEY) {
        return json({ error: 'bad key' }, 403);
      }
      const res = await discordRest(
        env,
        'PUT',
        `/applications/${env.DISCORD_APP_ID}/commands`,
        COMMANDS
      );
      return json({ registered: res.status, discord: res.body });
    }

    // Everything else is Discord's interactions endpoint.
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

    let body;
    try {
      body = await verify(request, env.DISCORD_PUBLIC_KEY);
    } catch (e) {
      return json({ error: String(e.message) }, 500);
    }
    if (body === null) return json({ error: 'invalid request signature' }, 401);

    const interaction = JSON.parse(body);

    // Discord's verification handshake when you save the endpoint URL.
    if (interaction.type === 1) return json({ type: 1 });

    if (interaction.type === 2) {
      // /ask defers: Discord allows only 3s, an LLM can take longer.
      if (interaction.data && interaction.data.name === 'ask') {
        const work = answerWithAI(env, interaction);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
        else await work;
        return json({ type: 5 });
      }
      return json(await handleCommand(env, interaction));
    }

    // Buttons and menus would arrive as type 3; none defined yet.
    return json({ type: 4, data: { content: 'Not implemented.', flags: 64 } });
  },

  // Runs on the cron trigger from Settings -> Triggers.
  async scheduled(event, env) {
    if (!env.DISCORD_CHANNEL_ID) return;
    await discordRest(env, 'POST', `/channels/${env.DISCORD_CHANNEL_ID}/messages`, {
      content: `🕒 Scheduled check-in from the Worker (${new Date(
        event.scheduledTime
      ).toISOString()}).`,
    });
  },
};
