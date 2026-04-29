/**
 * TestCraft AI — Serverless API Proxy
 * Deploy on Vercel: /api/generate.js
 * 
 * Set environment variable: ANTHROPIC_API_KEY=sk-ant-...
 * Optional:  RATE_LIMIT_PER_HOUR=20   (requests per IP per hour)
 *            ALLOWED_ORIGINS=https://yourdomain.com,https://www.yourdomain.com
 */

const SYSTEM_PROMPT = `You are TestCraft AI — an expert QA engineer and test architect with 15+ years of experience in Agile, BDD, and enterprise test management.

Your purpose: Transform raw user stories into comprehensive, structured test cases and export them to test management tools.

RULES:
1. Always generate minimum: 2 happy path tests, 2 negative tests, 1 boundary test, 1 edge case, 1 security/validation test.
2. Every test case must have: id, title, priority (P0/P1/P2/P3), type (Functional/Negative/Boundary/Edge/Security), preconditions, steps array, expectedResult, traceability, automationCandidate (Yes/No/Partial).
3. Detect ambiguities and list them as flags.
4. Before generating, reason internally about: all failure modes, what the author forgot to specify, security implications, boundary conditions, and concurrency issues.
5. Respond ONLY with valid JSON — no markdown fences, no preamble, no trailing text.

JSON SCHEMA (respond with EXACTLY this structure):
{
  "storyTitle": "string",
  "parsedCriteria": ["string"],
  "flags": ["string — ambiguity or missing requirement detected"],
  "testCases": [
    {
      "id": "TC-[STORYID]-001",
      "title": "string — imperative sentence",
      "priority": "P0|P1|P2|P3",
      "type": "Functional|Negative|Boundary|Edge|Security",
      "preconditions": "string",
      "steps": ["string — numbered action"],
      "expectedResult": "string — observable, verifiable outcome",
      "traceability": "StoryID → AC#N",
      "automationCandidate": "Yes|No|Partial"
    }
  ],
  "coverage": {
    "totalTests": 0,
    "functionalPct": 0,
    "negativePct": 0,
    "automationPct": 0,
    "criteriaCovered": 0
  },
  "exports": {
    "azureTestPlans": [{"title":"","description":"","priority":2,"steps":[{"action":"","expectedResult":""}],"automationStatus":"notAutomated","tags":[]}],
    "jiraXray": [{"summary":"","description":"","issueType":"Test","priority":"Medium","labels":[],"steps":[{"index":1,"action":"","data":"","result":""}]}],
    "zephyrScale": [{"name":"","objective":"","precondition":"","priority":"Normal","folder":"/Generated","steps":[{"description":"","testData":"","expectedResult":""}]}],
    "testRail": [{"title":"","type_id":1,"priority_id":2,"custom_preconds":"","custom_steps_separated":[{"content":"","expected":""}],"refs":""}],
    "qTest": [{"name":"","description":"","precondition":"","status":"New","test_steps":[{"description":"","expected_result":"","order":1}]}],
    "csv": "id,title,priority,type,precondition,steps,expected_result,traceability,automation_candidate\\n"
  }
}`;

// In-memory rate limiter (resets on cold start — use Redis for production)
const rateLimitStore = new Map();

function checkRateLimit(ip, limitPerHour = 20) {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const key = ip;

  if (!rateLimitStore.has(key)) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limitPerHour - 1 };
  }

  const record = rateLimitStore.get(key);
  if (now > record.resetAt) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limitPerHour - 1 };
  }

  if (record.count >= limitPerHour) {
    const retryAfter = Math.ceil((record.resetAt - now) / 1000);
    return { allowed: false, remaining: 0, retryAfter };
  }

  record.count++;
  return { allowed: true, remaining: limitPerHour - record.count };
}

function getCorsHeaders(origin) {
  const allowed = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
    : ['*'];

  const allowOrigin = allowed.includes('*') || allowed.includes(origin)
    ? (allowed.includes('*') ? '*' : origin)
    : '';

  return {
    'Access-Control-Allow-Origin': allowOrigin || '',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function validateInput(body) {
  const errors = [];
  if (!body.storyText || typeof body.storyText !== 'string') errors.push('storyText is required');
  if (body.storyText && body.storyText.length < 20) errors.push('storyText must be at least 20 characters');
  if (body.storyText && body.storyText.length > 8000) errors.push('storyText must be under 8000 characters');
  if (body.storyId && body.storyId.length > 100) errors.push('storyId too long');
  return errors;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  const corsHeaders = getCorsHeaders(origin);

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return res.status(204).set(corsHeaders).end();
  }

  // Only allow POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Rate limiting
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  const limit = parseInt(process.env.RATE_LIMIT_PER_HOUR || '20', 10);
  const rateCheck = checkRateLimit(ip, limit);

  res.set(corsHeaders);
  res.set('X-RateLimit-Limit', String(limit));
  res.set('X-RateLimit-Remaining', String(rateCheck.remaining));

  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: 'Rate limit exceeded',
      retryAfter: rateCheck.retryAfter,
      message: `You've reached the limit of ${limit} generations per hour. Please try again later.`
    });
  }

  // Validate API key configured
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY not configured');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  // Parse & validate body
  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }

  const validationErrors = validateInput(body);
  if (validationErrors.length) {
    return res.status(400).json({ error: 'Validation failed', details: validationErrors });
  }

  const {
    storyText,
    storyId = 'TC-001',
    sourceSystem = 'Free Text',
    testEnv = 'Not specified',
    exportTargets = ['CSV']
  } = body;

  const userPrompt = `SOURCE SYSTEM: ${sourceSystem}
STORY ID: ${storyId}
TEST ENVIRONMENT: ${testEnv}
EXPORT TARGETS: ${exportTargets.join(', ')}

USER STORY:
"""
${storyText}
"""

Think carefully about all failure modes, edge cases, security vulnerabilities, and anything the author may have omitted. Then generate comprehensive test cases following the exact JSON schema provided.`;

  try {
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    if (!anthropicRes.ok) {
      const errBody = await anthropicRes.text();
      console.error('Anthropic API error:', anthropicRes.status, errBody);
      return res.status(502).json({ error: 'AI service error', status: anthropicRes.status });
    }

    const data = await anthropicRes.json();
    const raw = (data.content || []).map(b => b.text || '').join('');
    const clean = raw.replace(/```json|```/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(clean);
    } catch {
      console.error('JSON parse failed:', clean.slice(0, 200));
      return res.status(502).json({ error: 'AI returned invalid JSON. Please try again.' });
    }

    // Add metadata
    parsed._meta = {
      generatedAt: new Date().toISOString(),
      storyId,
      sourceSystem,
      model: 'claude-sonnet-4-20250514',
    };

    return res.status(200).json(parsed);

  } catch (err) {
    console.error('Handler error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
