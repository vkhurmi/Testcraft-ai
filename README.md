# TestCraft AI — Deployment Guide

## Project Structure
```
testcraft/
├── api/
│   └── generate.js        ← Serverless API proxy (Vercel Function)
├── public/
│   ├── index.html          ← Landing + pricing page
│   └── app.html            ← The tool itself (from previous step)
├── vercel.json             ← Vercel routing + build config
├── package.json
├── .env.example            ← Copy to .env.local for local dev
└── README.md
```

---

## Deploy to Vercel (Recommended — 5 minutes)

### Step 1 — Push to GitHub
```bash
git init
git add .
git commit -m "Initial TestCraft AI deployment"
gh repo create testcraft-ai --public
git push origin main
```

### Step 2 — Connect to Vercel
1. Go to https://vercel.com/new
2. Import your GitHub repo
3. Click **Deploy** (Vercel auto-detects the config)

### Step 3 — Add your API key
In Vercel Dashboard → Project → Settings → Environment Variables:
```
ANTHROPIC_API_KEY    =  sk-ant-your-key-here
ALLOWED_ORIGINS      =  https://your-domain.vercel.app
RATE_LIMIT_PER_HOUR  =  20
```

### Step 4 — Add custom domain (optional)
Vercel Dashboard → Project → Settings → Domains → Add domain

**Done. Your site is live.**

---

## Deploy to Netlify (Alternative)

Netlify uses a slightly different function format. Create `netlify/functions/generate.js`:

```js
// Same code as api/generate.js but wrapped:
export const handler = async (event) => {
  // Parse body from event.body instead of req.body
  const body = JSON.parse(event.body || '{}');
  // ... rest of logic ...
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
    body: JSON.stringify(result)
  };
};
```

Set env vars in Netlify Dashboard → Site → Environment Variables.

---

## Local Development

```bash
npm install
cp .env.example .env.local
# Add your ANTHROPIC_API_KEY to .env.local
npx vercel dev
# Open http://localhost:3000
```

---

## Security Checklist Before Going Live

- [ ] Set `ALLOWED_ORIGINS` to your actual domain (not `*`)
- [ ] Set `RATE_LIMIT_PER_HOUR` to a safe value (20 recommended for free tier)
- [ ] Never commit `.env.local` or expose `ANTHROPIC_API_KEY` in client code
- [ ] Enable Vercel's DDoS protection (automatic on Pro plan)
- [ ] Set up Vercel spend alerts at https://vercel.com/account/billing
- [ ] Monitor your Anthropic API usage at https://console.anthropic.com

---

## Updating the Frontend API URL

In `public/app.html`, the fetch call should point to your API:

**Development:**
```js
const API_URL = 'http://localhost:3000/api/generate';
```

**Production:**
```js
const API_URL = '/api/generate';  // same-origin — no CORS needed
```

Or with a custom domain:
```js
const API_URL = 'https://api.testcraft.ai/generate';
```

---

## Monitoring & Analytics

- **Vercel Analytics**: Enable in Dashboard → Analytics (free)
- **API logs**: Vercel Dashboard → Project → Functions → Logs
- **Anthropic usage**: https://console.anthropic.com/usage
- **Errors**: Add Sentry by installing `@sentry/node` and wrapping the handler

---

## Rate Limiting Notes

The current in-memory rate limiter resets on each serverless cold start.
For production with high traffic, replace with Redis:

```bash
npm install @vercel/kv
```

```js
import { kv } from '@vercel/kv';
// Replace rateLimitStore.get/set with kv.get/set
```

Vercel KV (Redis) setup: https://vercel.com/docs/storage/vercel-kv
