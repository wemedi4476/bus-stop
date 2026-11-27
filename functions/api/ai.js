// Cloudflare Pages Function：代理 Cloudflare Workers AI
// POST /api/ai
//
// 走 Pages 的 Workers AI binding（context.env.AI），毋須任何 API key/token；
// 沒配置 binding 時回 501 並提示如何設定。
// 註：binding 只在 Cloudflare 執行環境（含 wrangler pages dev）存在。
//
// 請求：{ messages: [{role, content}] }，可選 model（預設見下）
// 回應：{ model, response }
// 預設模型由環境變數 AI_MODEL 決定（wrangler.toml 的 [vars]，或 dashboard > Settings > Variables）；
// 未設時用 FALLBACK_MODEL。
// 預設 @cf/mistralai/mistral-small-3.1-24b-instruct：免費層（10,000 Neurons/日）可用、繁中通順、
// 128k context；實測 1.4 秒、64 output tokens。推理型模型（如 @cf/zai-org/glm-4.7-flash）會先吐
// 1000+ reasoning tokens（實測 56 秒），超過前端 15 秒逾時，別拿來做短摘要。
// 註：舊預設 @cf/qwen/qwen3-30b-a3b-fp8 已於 2026-11-20 deprecated；DeepSeek v4.x 需 Workers Paid。
const FALLBACK_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';
// 只接受 @cf/<vendor>/<model> 兩層（每段必須以英數開頭），避免任何路徑/字串注入
const MODEL_RE = /^@cf\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/i;
const MAX_BODY_BYTES = 256 * 1024;

// 輸入上限：這個端點只服務「一句通勤摘要」，不需要長 prompt
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4000;

// 粗略限流：每個 isolate、每個 IP 10 分鐘最多 60 次。isolate 重啟即重設，屬 best-effort；
// 真正的配額保護請在 Cloudflare 加 Rate limiting 規則或 Turnstile。
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 60;
const rateHits = new Map();   // ip -> { count, resetAt }

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'unknown';
}

function rateLimited(ip) {
  const now = Date.now();
  if (rateHits.size > 5000) {
    for (const [k, v] of rateHits) if (v.resetAt <= now) rateHits.delete(k);   // 防 map 無限增長
  }
  const cur = rateHits.get(ip);
  if (!cur || cur.resetAt <= now) {
    rateHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return false;
  }
  cur.count += 1;
  return cur.count > RATE_MAX;
}

// 只擋「由其他網站發起」的瀏覽器呼叫；curl 這類沒有 Origin 的請求交由限流處理
function crossOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}

function tooLarge(body) {
  return body.messages.length > MAX_MESSAGES ||
    body.messages.some((m) => typeof (m && m.content) === 'string' && m.content.length > MAX_MESSAGE_CHARS);
}

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be a JSON object';
  return (Array.isArray(body.messages) && body.messages.length > 0)
    ? null
    : 'messages (non-empty array) is required';
}

function pickModel(body, env) {
  const envModel = (env && typeof env.AI_MODEL === 'string' && env.AI_MODEL) ? env.AI_MODEL : '';
  const m = (typeof body.model === 'string' && body.model) ? body.model : (envModel || FALLBACK_MODEL);
  return MODEL_RE.test(m) ? m : null;
}

function shapeResult(model, result) {
  return { model, response: (result && typeof result.response === 'string') ? result.response : result };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // 這是公開的代理端點：先擋跨站瀏覽器呼叫與過量呼叫，再讀 body
  if (crossOrigin(request)) return json(403, { error: 'cross-origin request denied' });
  if (rateLimited(clientIp(request))) return json(429, { error: 'too many requests, try again later' });

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return json(413, { error: 'request body too large (max ' + MAX_BODY_BYTES + ' bytes)' });
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'invalid JSON body' });
  }

  const invalid = validate(body);
  if (invalid) return json(422, { error: invalid });

  if (tooLarge(body)) {
    return json(413, { error: 'message too long (max ' + MAX_MESSAGE_CHARS + ' chars)' });
  }

  const model = pickModel(body, env);
  if (!model) return json(422, { error: 'model must look like @cf/<vendor>/<model>' });

  // 輸入錯誤先回（4xx），再檢查伺服器設定，錯誤分類才準確
  const ai = env && env.AI;
  if (!ai || typeof ai.run !== 'function') {
    return json(501, {
      error: 'Workers AI binding "AI" not configured',
      hint: 'wrangler.toml 加 [ai] binding = "AI"，或在 dashboard 的 Settings > Bindings 加 Workers AI binding，之後重新部署',
    });
  }

  try {
    const result = await ai.run(model, { messages: body.messages });
    return json(200, shapeResult(model, result));
  } catch (e) {
    return json(502, { error: 'workers ai request failed: ' + (e && e.message) });
  }
}
