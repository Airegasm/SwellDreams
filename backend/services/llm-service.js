/**
 * LLM Service - Supports both Text Completion (KoboldCpp) and Chat Completion (OpenAI-compatible)
 */

const http = require('http');
const https = require('https');
// Fresh connection per LLM request. Node ≥19 keeps sockets alive by default; llama-server (cpp-httplib)
// closes idle keep-alive sockets after ~5s, so a request that lands on one it just closed dies with
// "socket hang up" / ECONNRESET — frequent once several short background calls run between replies.
const NO_KEEPALIVE = { http: new http.Agent({ keepAlive: false }), https: new https.Agent({ keepAlive: false }) };
const { extractJsonFromResponse, safeJsonParse } = require('../utils/errors');
const { createLogger, sanitizeForLog } = require('../utils/logger');

const log = createLogger('LLM');

// Track active requests for abort capability
const activeRequests = new Set();

// Cache llama.cpp server capabilities (fetched from /props). Time-limited so a model hot-swap behind
// the same URL (e.g. LlamaHerder) picks up the new template/system-role support instead of using the
// previous model's caps forever.
let llamaCppCapsCache = null;
let llamaCppCapsCacheUrl = null;
let llamaCppCapsCacheTime = 0;
const LLAMACPP_CAPS_TTL_MS = 30000;

// Default sampler settings
const DEFAULT_SETTINGS = {
  llmUrl: '',
  apiType: 'auto',  // 'auto', 'text_completion', 'chat_completion'
  promptTemplate: 'none',  // 'none', 'chatml', 'llama', 'llama3', 'mistral', 'mistral-tekken', 'alpaca', 'vicuna', 'gemma2', 'gemma3', 'jinja'
  maxTokens: 150,
  contextTokens: 8192,
  streaming: false,
  trimIncompleteSentences: true,
  enableThinking: false,   // llama.cpp chat mode: let reasoning models think before replying
  temperature: 0.92,
  topK: 0,
  topP: 0.92,
  typicalP: 1,
  minP: 0.08,
  topA: 0,
  tfs: 1,
  topNsigma: 0,
  repetitionPenalty: 1.05,
  repPenRange: 2048,
  repPenSlope: 1,
  frequencyPenalty: 0,
  presencePenalty: 0,
  neutralizeSamplers: false,
  samplerOrder: [],
  // KoboldCpp advanced samplers
  dryMultiplier: 0,        // DRY repetition penalty multiplier (0 = disabled)
  dryBase: 1.75,           // DRY base
  dryAllowedLength: 2,     // DRY allowed length
  dryPenaltyLastN: 0,      // DRY penalty range (0 = auto)
  drySequenceBreakers: [], // DRY sequence breakers e.g. ["\n", ":", "\"", "*"]
  xtcThreshold: 0.1,       // XTC threshold
  xtcProbability: 0,       // XTC probability (0 = disabled)
  smoothingFactor: 0,      // Smoothing factor (0 = disabled)
  smoothingCurve: 1,       // Smoothing curve
  // Dynamic Temperature
  dynaTempRange: 0,        // Dynamic temperature range (0 = disabled)
  dynaTempExponent: 1,     // Dynamic temperature exponent
  // Mirostat
  mirostat: 0,             // Mirostat mode (0 = disabled, 1 = Mirostat, 2 = Mirostat 2.0)
  mirostatTau: 5,          // Mirostat target entropy
  mirostatEta: 0.1,        // Mirostat learning rate
  // Author's note injection depth (messages from end of transcript; SillyTavern-style)
  authorNoteDepth: 4,
  // Stop sequences and token control (defaults help prevent role confusion)
  stopSequences: ['\n[Player]:', '\n[Char]:', '\nUser:', '\nAssistant:'],
  bannedTokens: [],        // Banned token strings (KoboldCpp banned_tokens)
  bannedStrings: [],       // KoboldCpp anti-slop literal phrases (generation backtracks)
  logitBias: [],           // Array of [tokenId, bias] pairs (per-token steering / hard bans)
  grammar: '',             // GBNF grammar string (empty = disabled)
  // Generation / tokenization controls (NOT samplers — sent even when overrideSamplers is off)
  overrideSamplers: true,  // false = send only prompt/limits/stop/EOS, letting the server's launched profile govern samplers (e.g. llama-server / LlamaHerder)
  banEosToken: false,      // true = forbid the model's EOS token so it runs to max/stop. Kobold use_default_badwordsids / llama.cpp ignore_eos
  skipSpecialTokens: true, // strip special tokens from returned text (KoboldCpp skip_special_tokens)
  addBosToken: true,       // prepend the model BOS token (KoboldCpp add_bos_token)
  seed: -1,                // RNG seed (-1 = random). Kobold sampler_seed / llama.cpp seed
  nKeep: 0,                // llama.cpp: leading prompt tokens to retain on context overflow (0 = none, -1 = all)
  // --- Additional llama.cpp / KoboldCpp generation controls (SillyTavern parity) ---
  minKeep: 0,              // min tokens truncation samplers must keep (0 = off). llama.cpp min_keep
  temperatureLast: false,  // apply temperature LAST in the sampler chain (recommended for Cydonia/Mistral)
  noRepeatNgramSize: 0,    // hard-block repeated n-grams of this size (0 = off). KoboldCpp no_repeat_ngram_size
  skew: 0,                 // skew sampler (0 = off). KoboldCpp
  repPenDecay: 0           // repetition-penalty decay (0 = off). KoboldCpp rep_pen_decay
};

/**
 * Clamp a maxTokens value to a sane positive integer. NaN / non-numeric /
 * <= 0 values fall back to the setting default (150), guarding against an
 * empty or corrupt setting producing a 0-length (or negative) generation.
 * @param {*} value - Raw maxTokens setting
 * @returns {number}
 */
function clampMaxTokens(value) {
  const fallback = DEFAULT_SETTINGS.maxTokens || 150;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

/**
 * Detect API type from URL or use explicit setting
 * @param {string} url - LLM endpoint URL
 * @param {string} explicitType - Explicit API type ('auto', 'text_completion', 'chat_completion')
 * @returns {'chat_completion' | 'text_completion'}
 */
function detectApiType(url, explicitType = 'auto') {
  // If explicit type is set (not auto), use it
  if (explicitType && explicitType !== 'auto') {
    return explicitType;
  }

  // Auto-detect from URL
  if (!url) return 'text_completion';
  const lowerUrl = url.toLowerCase();
  if (lowerUrl.includes('/chat/completions') ||
      lowerUrl.includes('/v1/chat') ||
      lowerUrl.includes('openai') ||
      lowerUrl.includes('/api/v1/chat')) {
    return 'chat_completion';
  }
  return 'text_completion';
}

/**
 * Wrap prompt with instruct template tokens
 * @param {string} systemPrompt - System/instruction prompt
 * @param {string} prompt - User prompt / conversation
 * @param {string} template - Template type
 * @returns {string} - Wrapped prompt for text completion
 */
function wrapWithTemplate(systemPrompt, prompt, template) {
  if (!template || template === 'none') {
    // No wrapping - combine system + prompt directly
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
  }

  switch (template) {
    case 'chatml':
      // ChatML format: <|im_start|>role\ncontent<|im_end|>
      let chatml = '';
      if (systemPrompt) {
        chatml += `<|im_start|>system\n${systemPrompt}<|im_end|>\n`;
      }
      chatml += `<|im_start|>user\n${prompt}<|im_end|>\n`;
      chatml += `<|im_start|>assistant\n`;
      return chatml;

    case 'llama':
      // Llama/Mistral format: [INST] content [/INST]
      let llama = '';
      if (systemPrompt) {
        llama += `[INST] <<SYS>>\n${systemPrompt}\n<</SYS>>\n\n${prompt} [/INST]`;
      } else {
        llama += `[INST] ${prompt} [/INST]`;
      }
      return llama;

    case 'mistral':
      // Mistral v0.2+ format (simpler than Llama)
      let mistral = '';
      if (systemPrompt) {
        mistral += `[INST] ${systemPrompt}\n\n${prompt} [/INST]`;
      } else {
        mistral += `[INST] ${prompt} [/INST]`;
      }
      return mistral;

    case 'mistral-tekken':
      // Mistral v7 "Tekken" format: dedicated [SYSTEM_PROMPT] block, no spaces
      // inside [INST]. Used by Mistral Small 3.x and finetunes (e.g. Skyfall).
      // BOS (<s>) is added by the tokenizer server-side, so it is omitted here.
      let tekken = '';
      if (systemPrompt) {
        tekken += `[SYSTEM_PROMPT]${systemPrompt}[/SYSTEM_PROMPT]`;
      }
      tekken += `[INST]${prompt}[/INST]`;
      return tekken;

    case 'alpaca':
      // Alpaca format
      let alpaca = '';
      if (systemPrompt) {
        alpaca += `### Instruction:\n${systemPrompt}\n\n`;
      }
      alpaca += `### Input:\n${prompt}\n\n### Response:\n`;
      return alpaca;

    case 'vicuna':
      // Vicuna format
      let vicuna = '';
      if (systemPrompt) {
        vicuna += `${systemPrompt}\n\n`;
      }
      vicuna += `USER: ${prompt}\nASSISTANT: `;
      return vicuna;

    case 'llama3':
      // Llama 3 Instruct format
      let llama3 = '<|begin_of_text|>';
      if (systemPrompt) {
        llama3 += `<|start_header_id|>system<|end_header_id|>\n\n${systemPrompt}<|eot_id|>`;
      }
      llama3 += `<|start_header_id|>user<|end_header_id|>\n\n${prompt}<|eot_id|>`;
      llama3 += `<|start_header_id|>assistant<|end_header_id|>\n\n`;
      return llama3;

    case 'gemma2':
      // Gemma 2 format — no system role, system prompt prepended to first user turn
      let gemma2 = '<start_of_turn>user\n';
      if (systemPrompt) {
        gemma2 += `${systemPrompt}\n\n`;
      }
      gemma2 += `${prompt}<end_of_turn>\n`;
      gemma2 += `<start_of_turn>model\n`;
      return gemma2;

    case 'gemma3':
      // Gemma 3 format — system role is supported via API but the actual Jinja template
      // prepends system content to the first user turn (no <start_of_turn>system exists).
      // For text completion, use same format as gemma2.
      let gemma3 = '<start_of_turn>user\n';
      if (systemPrompt) {
        gemma3 += `${systemPrompt}\n\n`;
      }
      gemma3 += `${prompt}<end_of_turn>\n`;
      gemma3 += `<start_of_turn>model\n`;
      return gemma3;

    default:
      return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
  }
}

/**
 * Get template-specific stop tokens that signal end of generation
 */
function getTemplateStopTokens(template) {
  switch (template) {
    case 'gemma2':
    case 'gemma3':
      return ['<end_of_turn>'];
    case 'chatml':
      return ['<|im_end|>'];
    case 'llama3':
      return ['<|eot_id|>'];
    case 'llama':
    case 'mistral':
    case 'mistral-tekken':
      return ['</s>'];
    case 'alpaca':
      return ['### Instruction:', '### Input:'];
    case 'vicuna':
      return ['USER:', '</s>'];
    default:
      return [];
  }
}

/**
 * Convert a [[tokenId, bias], ...] list into KoboldCpp's logit_bias object form
 * ({ "tokenId": bias }). Returns null if there is nothing to send.
 */
function toKoboldLogitBias(logitBias) {
  if (!Array.isArray(logitBias) || logitBias.length === 0) return null;
  const obj = {};
  for (const entry of logitBias) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const id = parseInt(entry[0]);
    const bias = Number(entry[1]);
    if (Number.isNaN(id) || Number.isNaN(bias)) continue;
    obj[id] = bias;
  }
  return Object.keys(obj).length ? obj : null;
}

/**
 * Prepare a stop-sequence list for providers that cap the number of stops
 * (OpenAI / OpenRouter allow at most 4). The first entries of `stopSequences`
 * are the static role-confusion defaults; callers may append context-injected
 * cross-role guards. A naive slice(0, max) would silently drop those injected
 * guards. So we de-duplicate and prioritize the injected (later) stops, then
 * fall back to the leading defaults, before truncating to `max`.
 *
 * @param {string[]} stopSequences - Full ordered list (defaults first, injected last)
 * @param {number} max - Provider maximum (e.g. 4)
 * @returns {string[]}
 */
function capStopSequences(stopSequences, max = 4) {
  const stops = (stopSequences || []).filter(s => typeof s === 'string' && s.length > 0);
  if (stops.length <= max) {
    return [...new Set(stops)];
  }
  const defaults = DEFAULT_SETTINGS.stopSequences || [];
  const defaultSet = new Set(defaults);
  // Injected stops = anything not in the static defaults; keep their order.
  const injected = [];
  const baseDefaults = [];
  for (const s of stops) {
    if (defaultSet.has(s)) baseDefaults.push(s);
    else injected.push(s);
  }
  // Injected guards first, then defaults; de-dupe; truncate to provider max.
  const prioritized = [...new Set([...injected, ...baseDefaults])];
  return prioritized.slice(0, max);
}

/**
 * Normalize a [[tokenId, bias], ...] list for llama.cpp (array of [id, number]).
 * Returns null if there is nothing to send.
 */
function toLlamaLogitBias(logitBias) {
  if (!Array.isArray(logitBias) || logitBias.length === 0) return null;
  const out = [];
  for (const entry of logitBias) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const id = parseInt(entry[0]);
    const bias = Number(entry[1]);
    if (Number.isNaN(id) || Number.isNaN(bias)) continue;
    out.push([id, bias]);
  }
  return out.length ? out : null;
}

/**
 * Build request body for KoboldCpp (text completion)
 */
function buildTextCompletionRequest(prompt, settings) {
  const body = {
    prompt: prompt,
    max_length: clampMaxTokens(settings.maxTokens),
    max_context_length: settings.contextTokens
  };

  // --- Generation / tokenization controls (NOT samplers) ---
  // Always sent so they apply even when deferring samplers to the server.
  // EOS control: KoboldCpp historically defaults use_default_badwordsids to
  // true (which BANS EOS and causes run-on replies), so send it explicitly.
  body.use_default_badwordsids = !!settings.banEosToken;
  if (settings.addBosToken !== undefined) body.add_bos_token = settings.addBosToken !== false;
  if (settings.skipSpecialTokens !== undefined) body.skip_special_tokens = settings.skipSpecialTokens !== false;
  if (typeof settings.seed === 'number' && settings.seed >= 0) body.sampler_seed = settings.seed;

  // Stop sequences — merge user-defined + template-specific stop tokens
  const templateStops = getTemplateStopTokens(settings.promptTemplate);
  const userStops = settings.stopSequences || [];
  const allStops = [...new Set([...userStops, ...templateStops])];
  if (allStops.length > 0) {
    body.stop_sequence = allStops;
  }

  // Token / string control
  if (settings.bannedTokens && settings.bannedTokens.length > 0) {
    body.banned_tokens = settings.bannedTokens;
  }
  const koboldBannedStrings = [...(settings.bannedStrings || [])];
  // Directive-echo fence ban (parity with the llamacpp logit_bias ban — see buildLlamaCppRequest).
  if (settings.banFenceEcho !== false) koboldBannedStrings.push('===');
  if (koboldBannedStrings.length > 0) {
    body.banned_strings = koboldBannedStrings; // KoboldCpp anti-slop
  }
  const koboldLogitBias = toKoboldLogitBias(settings.logitBias);
  if (koboldLogitBias) body.logit_bias = koboldLogitBias;

  // Grammar (GBNF)
  if (settings.grammar && settings.grammar.trim()) {
    body.grammar = settings.grammar.trim();
  }

  // --- Samplers ---
  // Skipped entirely when overrideSamplers is false, so the server's launched
  // sampler profile governs (useful for llama.cpp/KoboldCpp configured upstream).
  if (settings.overrideSamplers !== false) {
    body.temperature = settings.temperature;
    body.top_p = settings.topP;
    body.top_k = settings.topK;
    body.typical = settings.typicalP;
    body.min_p = settings.minP;
    body.tfs = settings.tfs;
    body.top_a = settings.topA;
    body.rep_pen = settings.repetitionPenalty;
    body.rep_pen_range = settings.repPenRange;
    body.rep_pen_slope = settings.repPenSlope;
    body.presence_penalty = settings.presencePenalty;
    body.frequency_penalty = settings.frequencyPenalty;

    // Top N-Sigma (KoboldCpp field: nsigma)
    if (settings.topNsigma && settings.topNsigma > 0) {
      body.nsigma = settings.topNsigma;
    }

    // Sampler order
    if (settings.samplerOrder && settings.samplerOrder.length > 0) {
      body.sampler_order = settings.samplerOrder;
    }

    // DRY repetition penalty
    if (settings.dryMultiplier && settings.dryMultiplier > 0) {
      body.dry_multiplier = settings.dryMultiplier;
      body.dry_base = settings.dryBase || 1.75;
      body.dry_allowed_length = settings.dryAllowedLength || 2;
      body.dry_penalty_last_n = settings.dryPenaltyLastN || 0;
      if (settings.drySequenceBreakers && settings.drySequenceBreakers.length > 0) {
        body.dry_sequence_breakers = settings.drySequenceBreakers;
      }
    }

    // XTC (Exclude Top Choices)
    if (settings.xtcProbability && settings.xtcProbability > 0) {
      body.xtc_threshold = settings.xtcThreshold || 0.1;
      body.xtc_probability = settings.xtcProbability;
    }

    // Adaptive-P (koboldcpp / llama.cpp / ooba / tabby): target probability + decay. 0 = off.
    if (settings.adaptiveTarget && settings.adaptiveTarget > 0) {
      body.adaptive_target = settings.adaptiveTarget;
      body.adaptive_decay = settings.adaptiveDecay ?? 0.9;
    }

    // Smoothing
    if (settings.smoothingFactor && settings.smoothingFactor > 0) {
      body.smoothing_factor = settings.smoothingFactor;
      body.smoothing_curve = settings.smoothingCurve || 1;
    }

    // Dynamic Temperature
    if (settings.dynaTempRange && settings.dynaTempRange > 0) {
      body.dynatemp_range = settings.dynaTempRange;
      body.dynatemp_exponent = settings.dynaTempExponent || 1;
    }

    // Mirostat
    if (settings.mirostat && settings.mirostat > 0) {
      body.mirostat = settings.mirostat;
      body.mirostat_tau = settings.mirostatTau || 5;
      body.mirostat_eta = settings.mirostatEta || 0.1;
    }

    // SillyTavern-parity extras — gated on non-default; KoboldCpp uses the ones it supports and
    // ignores unknown keys.
    if (settings.minKeep && settings.minKeep > 0) body.min_keep = settings.minKeep;
    if (settings.temperatureLast) body.temperature_last = true;
    if (settings.noRepeatNgramSize && settings.noRepeatNgramSize > 0) body.no_repeat_ngram_size = settings.noRepeatNgramSize;
    if (settings.skew) body.skew = settings.skew;
    if (settings.repPenDecay && settings.repPenDecay > 0) body.rep_pen_decay = settings.repPenDecay;

    // Neutralize samplers if requested
    if (settings.neutralizeSamplers) {
      body.temperature = 1;
      body.top_p = 1;
      body.top_k = 0;
      body.typical = 1;
      body.min_p = 0;
      body.tfs = 1;
      body.top_a = 0;
      body.rep_pen = 1;
      body.nsigma = 0;
      body.presence_penalty = 0;
      body.frequency_penalty = 0;
      delete body.dry_multiplier;
      delete body.xtc_probability;
      delete body.adaptive_target;
      delete body.smoothing_factor;
    }
  }

  return body;
}

/**
 * Build request body for OpenAI-compatible (chat completion)
 */
function buildChatCompletionRequest(messages, settings) {
  const body = {
    model: settings.model || 'default',
    messages: messages,
    max_tokens: clampMaxTokens(settings.maxTokens)
  };

  // Samplers: honor overrideSamplers just like the text-completion / llama.cpp builders. When it's
  // explicitly false the caller wants the server's launched profile to govern, so send no samplers.
  const sendSamplers = settings.overrideSamplers !== false;
  if (sendSamplers) {
    body.temperature = settings.temperature;
    body.top_p = settings.topP;
    body.frequency_penalty = settings.frequencyPenalty;
    body.presence_penalty = settings.presencePenalty;
    if (settings.topK > 0) body.top_k = settings.topK;
    // KoboldCpp's OpenAI-compatible endpoint honors its native sampler fields (verified: min_p 1.0
    // makes temp-2 output deterministic), so a Kobold profile in Chat Completion mode keeps min-p,
    // rep-pen, DRY, XTC etc. — before this they were silently dropped and only temp/top-p/penalties
    // applied. Chat mode matters: each message is its own turn instead of one flattened transcript.
    if (settings.endpointStandard === 'kobold') {
      const native = buildTextCompletionRequest('', settings);
      for (const k of ['min_p', 'top_k', 'typical', 'tfs', 'top_a', 'rep_pen', 'rep_pen_range', 'rep_pen_slope', 'nsigma', 'sampler_order',
        'dry_multiplier', 'dry_base', 'dry_allowed_length', 'dry_penalty_last_n', 'dry_sequence_breakers', 'xtc_threshold', 'xtc_probability',
        'adaptive_target', 'adaptive_decay', 'smoothing_factor', 'smoothing_curve', 'dynatemp_range', 'dynatemp_exponent', 'mirostat', 'mirostat_tau', 'mirostat_eta',
        'min_keep', 'temperature_last', 'no_repeat_ngram_size', 'skew', 'rep_pen_decay', 'banned_tokens', 'logit_bias']) {
        if (native[k] !== undefined) body[k] = native[k];
      }
    }
  }

  // Stop sequences (OpenAI uses 'stop' parameter) — always sent, they are role guards, not samplers.
  if (settings.stopSequences && settings.stopSequences.length > 0) {
    // OpenAI allows up to 4 stop sequences — prioritize injected cross-role
    // guards over the static defaults before truncating.
    body.stop = capStopSequences(settings.stopSequences, 4);
  }

  // llama-server's chat endpoint takes the same native fields as /completion, so send exactly what
  // text mode sends (min-p, rep-pen, DRY, XTC, top-k 0, seed, grammar, token bans, every stop
  // sequence). Left out, the server silently falls back to its own defaults with DRY OFF.
  if (settings.endpointStandard === 'llamacpp') {
    const { prompt: _p, n_predict: _n, stream: _s, special: _sp, ...native } = buildLlamaCppRequest('', settings);
    Object.assign(body, native);
    // Read by the model's own template (others ignore it); must be a real boolean. Short helper calls
    // (summaries, state tracking) never think: it would eat their whole token budget.
    body.chat_template_kwargs = { enable_thinking: settings.enableThinking === true && (settings.maxTokens || 0) >= 300 };
  }

  // Neutralize samplers if requested (only meaningful when we are sending samplers at all)
  if (settings.neutralizeSamplers && sendSamplers) {
    body.temperature = 1;
    body.top_p = 1;
    body.frequency_penalty = 0;
    body.presence_penalty = 0;
  }

  return body;
}

/**
 * Make HTTP/HTTPS request to LLM endpoint
 */
function makeRequest(url, bodyOrMethod = 'POST', method = null) {
  // Handle both (url, body) and (url, method) signatures
  let body = bodyOrMethod;
  let requestMethod = method || 'POST';

  if (typeof bodyOrMethod === 'string' && bodyOrMethod.toUpperCase() === bodyOrMethod) {
    // bodyOrMethod is actually the method
    requestMethod = bodyOrMethod;
    body = null;
  }

  return new Promise((resolve, reject) => {
    try {
      const parsedUrl = new URL(url);
      const isHttps = parsedUrl.protocol === 'https:';
      const client = isHttps ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: requestMethod,
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        agent: isHttps ? NO_KEEPALIVE.https : NO_KEEPALIVE.http,
        timeout: 120000 // 2 minute timeout
      };

      const req = client.request(options, (res) => {
        let data = '';
        // A connection that dies mid-response emits 'close' WITHOUT 'end' — and destroys the
        // socket, killing the inactivity timeout with it. Without this guard the promise never
        // settles and the chat turn queue upstream wedges forever (double-settles are no-ops).
        res.on('close', () => {
          if (!res.complete) { activeRequests.delete(req); reject(new Error('Connection closed before the response completed')); }
        });
        res.on('error', (e) => { activeRequests.delete(req); reject(e); });
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          activeRequests.delete(req);
          let parsed = null;
          try {
            parsed = JSON.parse(data);
          } catch (e) {
            // Non-2xx with an unparseable body: surface the status + raw preview
            if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
              reject(new Error(`HTTP ${res.statusCode}: ${data.substring(0, 200)}`));
              return;
            }
            reject(new Error(`Failed to parse response: ${data.substring(0, 200)}`));
            return;
          }
          // Reject on non-2xx, preferring the provider's parsed error message
          if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
            const providerMsg = parsed && parsed.error
              ? (parsed.error.message || (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error)))
              : null;
            reject(new Error(providerMsg || `HTTP ${res.statusCode}: ${data.substring(0, 200)}`));
            return;
          }
          resolve(parsed);
        });
      });

      // Track this request
      activeRequests.add(req);

      req.on('error', (e) => {
        activeRequests.delete(req);
        reject(e);
      });
      req.on('timeout', () => {
        activeRequests.delete(req);
        req.destroy();
        reject(new Error('Request timeout'));
      });

      if (body) {
        req.write(JSON.stringify(body));
      }
      req.end();
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Make streaming HTTP/HTTPS request to LLM endpoint (SSE)
 * @param {string} url - Endpoint URL
 * @param {Object} body - Request body
 * @param {Function} onToken - Callback for each token received
 * @returns {Promise<string>} - Complete generated text
 */
function makeStreamingRequest(url, body, onToken) {
  return new Promise((resolve, reject) => {
    try {
      const parsedUrl = new URL(url);
      const isHttps = parsedUrl.protocol === 'https:';
      const client = isHttps ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream'
        },
        agent: isHttps ? NO_KEEPALIVE.https : NO_KEEPALIVE.http,
        timeout: 300000 // 5 minute timeout for streaming
      };

      let aborted = false;
      let fullText = '';

      const req = client.request(options, (res) => {
        let buffer = '';

        // Mid-stream connection death emits 'close' WITHOUT 'end' (and the socket's death kills
        // the inactivity timeout) — settle with the partial text like the abort/reset handler
        // does, so the promise can never zombie and wedge the chat turn queue upstream.
        res.on('close', () => {
          if (!res.complete) {
            activeRequests.delete(req);
            if (fullText.length > 0) resolve(fullText);
            else reject(new Error(`Stream closed before completion (HTTP ${res.statusCode || '?'})`));
          }
        });
        res.on('error', (e) => {
          activeRequests.delete(req);
          if (fullText.length > 0) resolve(fullText); else reject(e);
        });

        // Non-2xx responses (400 context overflow, 401/404/500, etc.) send a JSON error body with no
        // SSE "data:" lines — the parser would accumulate nothing and resolve with empty text, showing
        // the user a blank reply and no error. Detect the bad status, collect the body, and reject.
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          let errBody = '';
          res.on('data', c => { errBody += c.toString(); });
          res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${errBody.substring(0, 300)}`)));
          res.on('error', () => reject(new Error(`HTTP ${res.statusCode}`)));
          return;
        }

        res.on('data', chunk => {
          buffer += chunk.toString();

          // Process complete SSE events
          const lines = buffer.split('\n');
          buffer = lines.pop() || ''; // Keep incomplete line in buffer

          for (const line of lines) {
            if (line.startsWith('data:')) {
              const jsonStr = line.slice(5).trim();
              if (jsonStr && jsonStr !== '[DONE]') {
                try {
                  const data = JSON.parse(jsonStr);
                  // KoboldCpp format: { token: "..." }
                  if (data.token !== undefined) {
                    fullText += data.token;
                    if (onToken) onToken(data.token, fullText);
                  }
                  // OpenAI format: { choices: [{ delta: { content: "..." } }] }
                  else if (data.choices && data.choices[0]?.delta?.content) {
                    const token = data.choices[0].delta.content;
                    fullText += token;
                    if (onToken) onToken(token, fullText);
                  }
                  // llama.cpp native format: { content: "...", stop: false }
                  else if (data.content !== undefined && data.stop !== undefined) {
                    fullText += data.content;
                    if (onToken) onToken(data.content, fullText);
                  }
                } catch (e) {
                  // Skip malformed JSON
                }
              }
            }
          }
        });

        res.on('end', () => {
          activeRequests.delete(req);
          resolve(fullText);
        });
      });

      activeRequests.add(req);

      req.on('error', (e) => {
        activeRequests.delete(req);
        // Intentional aborts (e.g. emergency stop via req.destroy) surface as
        // ECONNRESET / ERR_STREAM_PREMATURE_CLOSE. Resolve with whatever text we
        // accumulated rather than discarding the partial generation.
        const isAbort = aborted || req._swellAborted;
        const isResetWithText = (e.code === 'ECONNRESET' || e.code === 'ERR_STREAM_PREMATURE_CLOSE') && fullText.length > 0;
        if (isAbort || isResetWithText) {
          // Flagged abort, or a reset after we already received tokens — keep
          // the partial generation instead of throwing it away.
          resolve(fullText);
          return;
        }
        reject(e);
      });
      req.on('timeout', () => {
        activeRequests.delete(req);
        req.destroy();
        reject(new Error('Streaming request timeout'));
      });

      // Mark intentional aborts so the error handler resolves partial text
      req.on('abort', () => { aborted = true; });

      req.write(JSON.stringify(body));
      req.end();
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Trim incomplete sentences from the end of text
 * Valid endings: . ? ! * "
 */
// Strip a trailing incomplete sentence — but NEVER a trailing device-control tag like [pump on].
// The tag is intentionally the final line with no sentence punctuation, so the raw sentence-trim
// would delete it before the device parser ever sees it. Peel it off, trim the prose, re-attach it
// on its own line. Central to every backend (Horde, llama.cpp, kobold, OpenRouter) — all call this.
function trimIncompleteSentences(text) {
  if (!text || typeof text !== 'string') return text;
  const tagMatch = text.match(/\s*\[\s*pump\b[^\]]*\]\s*$/i);
  if (tagMatch) {
    const tag = tagMatch[0].trim();
    const head = text.slice(0, tagMatch.index);
    if (!head.trim()) return tag;                                  // tag-only output
    return trimSentencesCore(head).replace(/\s+$/, '') + '\n' + tag;
  }
  return trimSentencesCore(text);
}

function trimSentencesCore(text) {
  if (!text || typeof text !== 'string') return text;

  let trimmed = text.trim();

  // Valid endings for roleplay text: . ? ! * … and closing quotes — straight " AND curly ” ’
  // (models often emit curly quotes; treating them as "unfinished" trimmed a complete last line).
  // A quote is only valid if preceded by text (closing quote), not if it's an opening quote.
  if (/[.?!*…”’]\s*$/.test(trimmed)) {
    return balanceQuotesAndAsterisks(trimmed);
  }
  // Check for closing quote: " preceded by sentence-ending punctuation or word char
  if (/[.?!*…\w,—-]["']\s*$/.test(trimmed)) {
    return balanceQuotesAndAsterisks(trimmed);
  }

  // Find the last valid ending character
  // For quotes, only count them if they appear to be closing quotes (preceded by punctuation or text)
  let lastValidEnd = Math.max(
    trimmed.lastIndexOf('.'),
    trimmed.lastIndexOf('?'),
    trimmed.lastIndexOf('!'),
    trimmed.lastIndexOf('*'),
    trimmed.lastIndexOf('…'),
    trimmed.lastIndexOf('”')
  );

  // Check for closing quotes - find last " that's preceded by punctuation or word
  const quoteMatches = [...trimmed.matchAll(/[.?!*\w]"/g)];
  if (quoteMatches.length > 0) {
    const lastClosingQuote = quoteMatches[quoteMatches.length - 1];
    const quotePos = lastClosingQuote.index + 1; // Position of the " itself
    if (quotePos > lastValidEnd) {
      lastValidEnd = quotePos;
    }
  }

  if (lastValidEnd > 0 && lastValidEnd >= trimmed.length * 0.7) {
    // Only trim if we keep at least 70% of the text
    trimmed = trimmed.substring(0, lastValidEnd + 1).trim();
    return balanceQuotesAndAsterisks(trimmed);
  }

  // Return original if no good trim point
  return balanceQuotesAndAsterisks(trimmed);
}

/**
 * Ensure quotes and asterisks are balanced (even count)
 * Adds closing characters if needed to properly close dialog and actions
 */
function balanceQuotesAndAsterisks(text) {
  if (!text || typeof text !== 'string') return text;

  let result = text;

  // Count double quotes
  const quoteCount = (result.match(/"/g) || []).length;
  if (quoteCount % 2 !== 0) {
    // Odd number of quotes - add closing quote
    result += '"';
  }

  // Count asterisks (used for actions like *walks over*)
  const asteriskCount = (result.match(/\*/g) || []).length;
  if (asteriskCount % 2 !== 0) {
    // Odd number of asterisks - add closing asterisk
    result += '*';
  }

  return result;
}

/**
 * Extract generated text from response based on API type
 */
function extractGeneratedText(response, apiType) {
  if (apiType === 'chat_completion') {
    // OpenAI format
    if (response.choices && response.choices[0]) {
      if (response.choices[0].message) {
        // Reasoning models (e.g. DeepSeek R1) may return content:null with a separate reasoning
        // field. Coalesce to '' so downstream .trim() never throws on null.
        if (response.choices[0].message.reasoning_content) noteReasoning(response.choices[0].message.reasoning_content);
        return response.choices[0].message.content ?? '';
      }
      if (response.choices[0].text) {
        return response.choices[0].text;
      }
    }
  } else {
    // KoboldCpp format
    if (response.results && response.results[0]) {
      return response.results[0].text;
    }
    // Alternative KoboldCpp format
    if (response.content) {
      return response.content;
    }
    // Direct text response
    if (typeof response.text === 'string') {
      return response.text;
    }
  }

  // Before the generic failure, surface a top-level provider error if present
  // (mirrors makeOpenRouterRequest's error handling).
  if (response && response.error) {
    const msg = response.error.message
      || (typeof response.error === 'string' ? response.error : JSON.stringify(response.error));
    throw new Error(msg || 'LLM provider returned an error');
  }

  throw new Error('Could not extract generated text from response');
}

/**
 * Main LLM generation function
 * @param {Object} options
 * @param {string} options.prompt - For text completion mode
 * @param {Array} options.messages - For chat completion mode [{role, content}]
 * @param {string} options.systemPrompt - System prompt (used in chat mode)
 * @param {Object} options.settings - Sampler settings
 * @returns {Promise<{text: string, apiType: string}>}
 */
// Anti-meta output guard appended to EVERY system prompt (all endpoints). Curbs models like Cydonia
// that preface replies with bracketed acknowledgements of the instructions or markdown scene headers —
// the same junk stripStrayBrackets removes after the fact, but stopping it at generation saves the
// output tokens too. Deliberately does NOT dictate voice/quotes (safe for summaries + utility calls).
const OUTPUT_HYGIENE_GUARD = '\n\n=== OUTPUT (MANDATORY) ===\n' +
  'Do NOT acknowledge, restate, echo, or comment on these instructions. Do NOT preface your output with ' +
  'planning notes, intentions, or bracketed meta such as "[Understood...]" or "[As the character I will...]". ' +
  'Do NOT output any line that begins with "#" (no markdown headers or scene labels). Device tags like ' +
  '[pump on] are allowed. Begin directly with the requested content.\n=== END OUTPUT ===';

// ---- Prompt log (Prompt Inspector) ----
// Every generation records exactly what was sent (system prompt as sent, prompt / messages, the
// samplers in effect). Ring buffer in memory only — the 🔍 on a chat message shows the request that
// produced it. Never persisted, never sent anywhere.
const PROMPT_LOG_MAX = 40;
const promptLog = [];
let promptLogSeq = 0;
function recordPrompt(kind, systemPrompt, prompt, messages, s) {
  try {
    const pick = (k) => s[k];
    promptLog.push({
      id: ++promptLogSeq, ts: Date.now(), kind,
      systemPrompt: systemPrompt || '', prompt: prompt || '',
      messages: Array.isArray(messages) ? messages.map(m => ({ role: m.role, content: String(m.content || '') })) : null,
      settings: {
        endpoint: pick('endpointStandard'), template: pick('promptTemplate'), model: pick('detectedModelName') || pick('openRouterModel') || pick('hordeModel') || '',
        maxTokens: pick('maxTokens'), contextTokens: pick('contextTokens'), temperature: pick('temperature'), topP: pick('topP'), topK: pick('topK'),
        minP: pick('minP'), repetitionPenalty: pick('repetitionPenalty'), dryMultiplier: pick('dryMultiplier'), xtcProbability: pick('xtcProbability'),
        dynaTempRange: pick('dynaTempRange'), adaptiveTarget: pick('adaptiveTarget'), adaptiveDecay: pick('adaptiveDecay'), streaming: pick('streaming'),
      },
    });
    if (promptLog.length > PROMPT_LOG_MAX) promptLog.splice(0, promptLog.length - PROMPT_LOG_MAX);
  } catch (e) { /* the log must never break generation */ }
}
function getPromptLog() { return promptLog.slice(); }

// Reasoning capture: thinking text from reasoning models (<think> blocks, reasoning_content) is kept
// here for the server to attach to the reply (collapsible 💭 in chat) instead of being thrown away.
let _lastReasoning = null;
function noteReasoning(t) { const x = String(t || '').trim(); if (x) _lastReasoning = { text: x.slice(0, 20000), at: Date.now() }; }
function takeReasoning(maxAgeMs = 120000) {
  const r = _lastReasoning; _lastReasoning = null;
  return r && Date.now() - r.at < maxAgeMs ? r.text : null;
}

async function generate(options) {
  const { prompt, messages, settings = {} } = options;
  const systemPrompt = options.systemPrompt ? options.systemPrompt + OUTPUT_HYGIENE_GUARD : options.systemPrompt;
  const mergedSettings = { ...DEFAULT_SETTINGS, ...settings };
  recordPrompt('generate', systemPrompt, prompt, messages, mergedSettings);

  // Check if using OpenRouter
  if (mergedSettings.endpointStandard === 'openrouter') {
    if (!mergedSettings.openRouterApiKey) {
      throw new Error('OpenRouter API key not configured');
    }
    return generateOpenRouter({ prompt, messages, systemPrompt, settings: mergedSettings });
  }

  // Check if using AI Horde
  if (mergedSettings.endpointStandard === 'aihorde') {
    return generateHorde({ prompt, messages, systemPrompt, settings: mergedSettings });
  }

  // Check if using llama.cpp native
  if (mergedSettings.endpointStandard === 'llamacpp') {
    return generateLlamaCpp({ prompt, messages, systemPrompt, settings: mergedSettings });
  }

  if (!mergedSettings.llmUrl) {
    throw new Error('LLM URL not configured');
  }

  const apiType = detectApiType(mergedSettings.llmUrl, mergedSettings.apiType);
  let requestBody;
  let endpoint = mergedSettings.llmUrl;

  if (apiType === 'chat_completion') {
    // Build messages array, handling models without system role support
    const chatMessages = buildChatMessages(systemPrompt, prompt, messages, mergedSettings);

    requestBody = buildChatCompletionRequest(chatMessages, mergedSettings);

    // Append the OpenAI-compatible chat path if the URL is bare (mirrors the streaming path).
    // Without this, a non-streaming chat request POSTs to the raw llmUrl and misses the route.
    if (!endpoint.includes('/chat/completions')) {
      endpoint = endpoint.replace(/\/?$/, '/v1/chat/completions');
    }
  } else {
    // Text completion - apply template wrapping
    let userPrompt = prompt || '';

    if (!userPrompt && messages && messages.length > 0) {
      // Convert messages to text format
      userPrompt = messages.map(m => {
        if (m.role === 'system') return m.content;
        if (m.role === 'user') return `User: ${m.content}`;
        if (m.role === 'assistant') return `Assistant: ${m.content}`;
        return m.content;
      }).join('\n');
    }

    // Apply instruct template wrapping
    const fullPrompt = wrapWithTemplate(systemPrompt, userPrompt, mergedSettings.promptTemplate);

    requestBody = buildTextCompletionRequest(fullPrompt, mergedSettings);

    // Ensure we're hitting the generate endpoint for KoboldCpp
    if (!endpoint.includes('/generate') && !endpoint.includes('/completions')) {
      endpoint = endpoint.replace(/\/?$/, '/api/v1/generate');
    }
  }

  log.info(`Making ${apiType} request to ${endpoint}`);
  log.debug('Request size:', sanitizeForLog(requestBody.prompt || requestBody.messages));

  const response = await makeRequest(endpoint, requestBody);
  log.debug('Response received:', sanitizeForLog(response));

  let generatedText = extractGeneratedText(response, apiType);
  log.debug('Extracted text length:', generatedText ? generatedText.length : 0);

  // Apply sentence trimming if enabled
  if (mergedSettings.trimIncompleteSentences) {
    const beforeTrim = generatedText;
    generatedText = trimIncompleteSentences(generatedText);
    if (beforeTrim !== generatedText) {
      log.debug('Trimmed incomplete sentence. New length:', generatedText.length);
    }
  }

  return {
    text: generatedText.trim(),
    apiType: apiType
  };
}

/**
 * Streaming LLM generation function
 * @param {Object} options
 * @param {string} options.prompt - For text completion mode
 * @param {string} options.systemPrompt - System prompt
 * @param {Object} options.settings - Sampler settings
 * @param {Function} options.onToken - Callback for each token: (token, fullText) => void
 * @returns {Promise<{text: string, apiType: string}>}
 */
async function generateStream(options) {
  const { prompt, messages, settings = {}, onToken, onChunk } = options;
  const systemPrompt = options.systemPrompt ? options.systemPrompt + OUTPUT_HYGIENE_GUARD : options.systemPrompt;
  const mergedSettings = { ...DEFAULT_SETTINGS, ...settings };
  recordPrompt('stream', systemPrompt, prompt, messages, mergedSettings);

  // Callers are inconsistent: some pass onToken(token, fullText), others pass
  // onChunk(chunk). Invoke whichever is provided so live tokens are never dropped.
  const emitToken = (token, fullText) => {
    if (onToken) onToken(token, fullText);
    if (onChunk) onChunk(token, fullText);
  };

  // AI Horde has no streaming API — generate fully, then emit as a single chunk
  // so the streaming UI path still works. (Checked before the llmUrl guard since
  // Horde is keyed, not URL-based.)
  if (mergedSettings.endpointStandard === 'aihorde') {
    const result = await generateHorde({ prompt, messages, systemPrompt, settings: mergedSettings });
    emitToken(result.text, result.text);
    return result;
  }

  // OpenRouter is keyed (not llmUrl-based) and has no SSE plumbing here — generate fully via the
  // normal OpenRouter path, then emit as one chunk so the streaming UI still works. Previously
  // this fell through to the kobold/llamacpp URL branch and hit the WRONG backend (audit H17).
  if (mergedSettings.endpointStandard === 'openrouter') {
    const result = await generate({ prompt, messages, systemPrompt: options.systemPrompt, settings: mergedSettings });
    emitToken(result.text, result.text);
    return result;
  }

  if (!mergedSettings.llmUrl) {
    throw new Error('LLM URL not configured');
  }

  // llama.cpp streaming
  if (mergedSettings.endpointStandard === 'llamacpp') {
    const baseUrl = getLlamaCppBaseUrl(mergedSettings.llmUrl);
    let requestBody;
    let endpoint;
    let slotLease = null;

    if (await pickLlamaCppChat(mergedSettings, baseUrl)) {
      // Jinja mode: stream via /v1/chat/completions
      let effectiveSettings = mergedSettings;
      if (mergedSettings.supportsSystemRole === undefined) {
        const caps = await getLlamaCppCaps(baseUrl);
        effectiveSettings = { ...mergedSettings, supportsSystemRole: caps.supportsSystemRole };
      }
      const chatMessages = buildChatMessages(systemPrompt, prompt, messages, effectiveSettings);
      requestBody = buildChatCompletionRequest(chatMessages, effectiveSettings);
      requestBody.stream = true;
      endpoint = `${baseUrl}/v1/chat/completions`;
    } else {
      // Text completion mode: stream via /completion
      let userPrompt = prompt || '';
      if (!userPrompt && messages && messages.length > 0) {
        userPrompt = messages.map(m => {
          if (m.role === 'system') return m.content;
          if (m.role === 'user') return `User: ${m.content}`;
          if (m.role === 'assistant') return `Assistant: ${m.content}`;
          return m.content;
        }).join('\n');
      }
      // Resolve template — if 'jinja' or 'none', auto-detect from server
      let template = mergedSettings.promptTemplate;
      if (!template || template === 'none' || template === 'jinja') {
        const caps = await getLlamaCppCaps(baseUrl);
        const tmplLower = (caps.chatTemplate || '').toLowerCase();
        if (tmplLower === 'gemma' || caps.chatTemplate.includes('<start_of_turn>')) {
          template = caps.supportsSystemRole ? 'gemma3' : 'gemma2';
        } else if (tmplLower === 'chatml' || caps.chatTemplate.includes('<|im_start|>')) {
          template = 'chatml';
        } else if (tmplLower === 'llama3' || caps.chatTemplate.includes('<|start_header_id|>')) {
          template = 'llama3';
        } else if (tmplLower === 'llama2') {
          template = 'llama';
        } else if (tmplLower === 'mistral-tekken' || caps.chatTemplate.includes('[SYSTEM_PROMPT]')) {
          template = 'mistral-tekken';
        } else if (tmplLower === 'mistral' || caps.chatTemplate.includes('[INST]')) {
          template = 'mistral';
        } else if (tmplLower) {
          template = 'chatml';
        }
        if (template !== mergedSettings.promptTemplate) {
          console.log(`[LLM] Stream: Resolved template '${mergedSettings.promptTemplate}' → '${template}'`);
        }
      }
      const fullPrompt = await closeThinking(wrapWithTemplate(systemPrompt, userPrompt, template), template, baseUrl);
      // n_keep must cover the templated system head: on context overflow the
      // server truncates from the front, and with n_keep unset the system
      // block/card is evicted first — the model then "scene-restarts" with
      // total amnesia. chars/3.2 overestimates tokens, which errs toward also
      // keeping a little early history (harmless).
      const nKeepStream = (typeof mergedSettings.nKeep === 'number' && (mergedSettings.nKeep > 0 || mergedSettings.nKeep === -1))
        ? mergedSettings.nKeep
        : (systemPrompt ? Math.ceil((fullPrompt.length - userPrompt.length + 16) / 3.2) : 0);
      requestBody = buildLlamaCppRequest(fullPrompt, { ...mergedSettings, promptTemplate: template, nKeep: nKeepStream });
      requestBody.stream = true;
      endpoint = `${baseUrl}/completion`;
      slotLease = await acquireLlamaSlot(baseUrl, fullPrompt, mergedSettings);
      if (slotLease) requestBody.id_slot = slotLease.id;
    }

    console.log(`[LLM] Making streaming llama.cpp request to ${endpoint} (template: ${mergedSettings.promptTemplate || 'none'})`);
    console.log(`[LLM] Stop tokens: ${JSON.stringify(requestBody.stop || [])}`);

    let generatedText;
    try {
      generatedText = await makeStreamingRequest(endpoint, requestBody, emitToken);
      if (slotLease) slotLease.release(false);
    } catch (e) {
      if (slotLease) slotLease.release(true);
      throw e;
    }

    if (mergedSettings.trimIncompleteSentences && generatedText) {
      generatedText = trimIncompleteSentences(generatedText);
    }

    return { text: generatedText?.trim() || '', apiType: 'llamacpp' };
  }

  const apiType = detectApiType(mergedSettings.llmUrl, mergedSettings.apiType);
  let requestBody;
  let endpoint = mergedSettings.llmUrl;

  if (apiType === 'chat_completion') {
    // Build messages array, handling models without system role support
    const chatMessages = buildChatMessages(systemPrompt, prompt, messages, mergedSettings);

    requestBody = buildChatCompletionRequest(chatMessages, mergedSettings);
    requestBody.stream = true;

    if (!endpoint.includes('/chat/completions')) {
      endpoint = endpoint.replace(/\/?$/, '/v1/chat/completions');
    }
  } else {
    // Text completion - apply template wrapping
    const fullPrompt = wrapWithTemplate(systemPrompt, prompt, mergedSettings.promptTemplate);
    requestBody = buildTextCompletionRequest(fullPrompt, mergedSettings);

    // KoboldCpp streaming endpoint
    if (endpoint.includes('/api/v1/generate')) {
      endpoint = endpoint.replace('/api/v1/generate', '/api/extra/generate/stream');
    } else if (!endpoint.includes('/stream')) {
      endpoint = endpoint.replace(/\/?$/, '/api/extra/generate/stream');
    }
  }

  console.log(`[LLM] Making streaming ${apiType} request to ${endpoint}`);

  let generatedText = await makeStreamingRequest(endpoint, requestBody, emitToken);

  // Apply sentence trimming if enabled
  if (mergedSettings.trimIncompleteSentences && generatedText) {
    generatedText = trimIncompleteSentences(generatedText);
  }

  return {
    text: generatedText?.trim() || '',
    apiType: apiType
  };
}

/**
 * Test LLM connection
 */
async function testConnection(settings) {
  try {
    // llama.cpp: use /health and /props endpoints
    if (settings.endpointStandard === 'llamacpp') {
      const baseUrl = settings.llmUrl
        .replace(/\/v1\/chat\/completions.*$/, '')
        .replace(/\/v1\/completions.*$/, '')
        .replace(/\/completion.*$/, '')
        .replace(/\/?$/, '');
      let modelName = null;
      let contextSize = null;
      let chatTemplate = null;
      let supportsSystemRole = true;

      // Reachability. Prefer /health, but do NOT hard-fail on it: model-swapping proxies
      // (llama-swap / LlamaHerder) may not expose a standard /health, or may return non-ok / 503
      // while a model loads on demand, yet still generate fine. Treat the server as reachable if
      // EITHER /health is ok OR /props responds (checked below).
      let healthOk = false;
      try {
        const healthResult = await makeRequest(`${baseUrl}/health`, 'GET');
        if (healthResult && healthResult.status === 'ok') healthOk = true;
      } catch (e) {
        console.log('[LLM] llama.cpp /health probe failed (falling back to /props):', e.message);
      }

      // Get model info, context size, and chat template from /props (also the reachability fallback)
      let propsOk = false;
      try {
        const propsUrl = `${baseUrl}/props`;
        console.log('[LLM] llama.cpp props:', propsUrl);
        const propsResult = await makeRequest(propsUrl, 'GET');
        if (propsResult) {
          propsOk = true;
          // Model name: try model_alias (display name) → model_path basename → legacy fields
          modelName = propsResult.model_alias
            || (propsResult.model_path ? propsResult.model_path.split('/').pop().replace(/\.gguf$/i, '') : null)
            || propsResult.default_generation_settings?.model
            || propsResult.model
            || null;
          contextSize = propsResult.default_generation_settings?.n_ctx
            ?? propsResult.n_ctx
            ?? null;
          if (contextSize) {
            console.log(`[LLM] llama.cpp reported context size: ${contextSize}`);
          }

          // Auto-detect chat template from model props
          const tmpl = propsResult.chat_template || propsResult.chatTemplate || '';
          supportsSystemRole = propsResult.chat_template_caps?.supports_system_role
            ?? inferSystemRoleSupport(tmpl);
          if (tmpl) {
            // Log a short summary, not the whole template (can be thousands of chars of Jinja noise).
            console.log(`[LLM] llama.cpp chat_template detected (${tmpl.length} chars), supports_system_role: ${supportsSystemRole}`);
            const tmplLower = tmpl.toLowerCase();
            if (tmplLower === 'gemma' || tmpl.includes('<start_of_turn>')) {
              chatTemplate = supportsSystemRole ? 'gemma3' : 'gemma2';
            } else if (tmplLower === 'chatml' || tmpl.includes('<|im_start|>')) {
              chatTemplate = 'chatml';
            } else if (tmplLower === 'llama2' || (tmpl.includes('[INST]') && tmpl.includes('<<SYS>>'))) {
              chatTemplate = 'llama';
            } else if (tmplLower === 'llama3' || tmpl.includes('<|start_header_id|>')) {
              chatTemplate = 'llama3';
            } else if (tmplLower === 'mistral-tekken' || tmplLower === 'mistral-v7' || tmpl.includes('[SYSTEM_PROMPT]')) {
              // Mistral v7 "Tekken" templates use a dedicated [SYSTEM_PROMPT] block
              // *and* [INST] — check this before the generic [INST] → mistral case.
              chatTemplate = 'mistral-tekken';
            } else if (tmplLower === 'mistral' || tmplLower === 'mistral-v1' || tmpl.includes('[INST]')) {
              chatTemplate = 'mistral';
            } else if (tmplLower === 'vicuna') {
              chatTemplate = 'vicuna';
            } else if (tmplLower === 'alpaca') {
              chatTemplate = 'alpaca';
            } else {
              chatTemplate = 'chatml'; // safe fallback
            }
            console.log(`[LLM] Auto-detected chat template: ${chatTemplate}`);
          }
        }
      } catch (e) {
        console.log('[LLM] Failed to fetch llama.cpp props:', e.message);
      }

      // Only fail if the server answered NEITHER probe — otherwise it's up (a swapper will load the
      // model on the first generation request).
      if (!healthOk && !propsOk) {
        return { success: false, error: 'llama.cpp server not reachable (neither /health nor /props responded)' };
      }

      return {
        success: true,
        response: healthOk ? 'Health OK' : 'Reachable (via /props)',
        apiType: 'llamacpp',
        modelName: modelName,
        contextSize: contextSize,
        chatTemplate: chatTemplate,
        supportsSystemRole: supportsSystemRole
      };
    }

    // Try to get model info and context size first
    let modelName = null;
    let contextSize = null;
    const apiType = detectApiType(settings.llmUrl, settings.apiType);

    if (apiType === 'chat_completion') {
      // For OpenAI-compatible, try /v1/models endpoint
      const baseUrl = settings.llmUrl.replace(/\/v1\/chat\/completions.*$/, '');
      try {
        const modelsUrl = `${baseUrl}/v1/models`;
        const modelsResult = await makeRequest(modelsUrl, 'GET');
        if (modelsResult.data && modelsResult.data.length > 0) {
          modelName = modelsResult.data[0].id;
          // Some OpenAI-compatible servers report context length in model info
          if (modelsResult.data[0].context_length) {
            contextSize = modelsResult.data[0].context_length;
          }
        }
      } catch (e) {
        // Models endpoint not available, skip
      }
    } else {
      // For KoboldCpp, try /api/v1/model endpoint
      const baseUrl = settings.llmUrl.replace(/\/api\/v1\/generate.*$/, '');
      try {
        const modelUrl = `${baseUrl}/api/v1/model`;
        console.log('[LLM] Fetching model from:', modelUrl);
        const modelResult = await makeRequest(modelUrl, 'GET');
        console.log('[LLM] Model result:', modelResult);

        // KoboldCpp returns { result: "model_name" }
        if (modelResult && modelResult.result) {
          modelName = modelResult.result;
        }
      } catch (e) {
        console.log('[LLM] Failed to fetch model name:', e.message);
      }

      // KoboldCpp: try to get max context length
      try {
        const ctxUrl = `${baseUrl}/api/extra/true_max_context_length`;
        const ctxResult = await makeRequest(ctxUrl, 'GET');
        if (ctxResult && ctxResult.value) {
          contextSize = ctxResult.value;
          console.log(`[LLM] KoboldCpp reported context size: ${contextSize}`);
        }
      } catch (e) {
        // Endpoint not available, skip
      }
    }

    const result = await generate({
      prompt: 'Say "Connection successful!" and nothing else.',
      settings: { ...settings, maxTokens: 20 }
    });

    return {
      success: true,
      response: result.text,
      apiType: result.apiType,
      modelName: modelName,
      contextSize: contextSize
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * Abort all active LLM requests
 * Used for emergency stop
 */
function abortAllRequests() {
  const count = activeRequests.size;
  console.log(`[LLM] Aborting ${count} active request(s)`);
  for (const req of activeRequests) {
    try {
      // Flag as an intentional abort so streaming handlers resolve their
      // accumulated partial text instead of rejecting on ECONNRESET.
      req._swellAborted = true;
      req.destroy();
    } catch (e) {
      console.error('[LLM] Error destroying request:', e.message);
    }
  }
  activeRequests.clear();
  return count;
}

// ============================================
// OpenRouter Support
// ============================================

const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1';

// Verbose request/response dumps (bodies, headers, raw payloads) are gated
// behind LOG_LEVEL=DEBUG so secrets and prompts never hit production logs.
const LLM_DEBUG = process.env.LOG_LEVEL === 'DEBUG';

/**
 * Mask an API key for logging — never log the key material itself, only a
 * fixed-length redaction that confirms presence.
 */
function maskKey(key) {
  if (!key || typeof key !== 'string') return '(none)';
  return '***redacted***';
}

/**
 * Fetch available models from OpenRouter
 * @param {string} apiKey - OpenRouter API key
 * @returns {Promise<Array>} - Array of model objects with id, name, pricing, context_length
 */
async function fetchOpenRouterModels(apiKey) {
  console.log('[LLM] Fetching OpenRouter models...');

  return new Promise((resolve, reject) => {
    const url = new URL(`${OPENROUTER_API_URL}/models`);
    const options = {
      hostname: url.hostname,
      path: url.pathname,
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://swelldreams.app',
        'X-Title': 'SwellDreams'
      }
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) {
            reject(new Error(parsed.error.message || 'OpenRouter API error'));
            return;
          }
          const models = parsed.data || [];
          console.log(`[LLM] Fetched ${models.length} OpenRouter models`);
          resolve(models);
        } catch (e) {
          reject(new Error('Failed to parse OpenRouter response'));
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

/**
 * Build request body for OpenRouter chat completion
 * @param {Array} messages - Chat messages array
 * @param {Object} settings - LLM settings
 * @returns {Object} - Request body
 */
function buildOpenRouterRequest(messages, settings) {
  const body = {
    model: settings.openRouterModel || 'openai/gpt-3.5-turbo',
    messages: messages,
    max_tokens: clampMaxTokens(settings.maxTokens),
    temperature: settings.temperature ?? 0.92,
    top_p: settings.topP ?? 0.92,
    frequency_penalty: settings.frequencyPenalty ?? 0,
    presence_penalty: settings.presencePenalty ?? 0
  };

  // Add optional parameters if set
  if (settings.topK > 0) {
    body.top_k = settings.topK;
  }

  // Stop sequences (OpenRouter uses OpenAI format) — prioritize injected
  // cross-role guards over the static defaults before truncating to 4.
  if (settings.stopSequences && settings.stopSequences.length > 0) {
    body.stop = capStopSequences(settings.stopSequences, 4);
  }

  // OpenRouter streaming requires SSE parsing - disable for now
  // TODO: Implement proper SSE streaming for OpenRouter
  body.stream = false;

  // Neutralize samplers if requested
  if (settings.neutralizeSamplers) {
    body.temperature = 1;
    body.top_p = 1;
    body.frequency_penalty = 0;
    body.presence_penalty = 0;
  }

  return body;
}

/**
 * Make a request to OpenRouter API
 * @param {string} endpoint - API endpoint (e.g., '/chat/completions')
 * @param {string} apiKey - OpenRouter API key
 * @param {Object} body - Request body
 * @returns {Promise<Object>} - Response data
 */
function makeOpenRouterRequest(endpoint, apiKey, body) {
  return new Promise((resolve, reject) => {
    // Debug: Check API key
    if (!apiKey) {
      console.error('[OpenRouter DEBUG] API key is missing or undefined!');
      reject(new Error('OpenRouter API key is not configured'));
      return;
    }
    console.log(`[OpenRouter] API key present: ${!!apiKey} (${maskKey(apiKey)})`);

    const url = new URL(`${OPENROUTER_API_URL}${endpoint}`);
    const bodyStr = JSON.stringify(body);

    // Debug: Log request details (gated — may contain prompt content)
    if (LLM_DEBUG) {
      console.log(`[OpenRouter DEBUG] Request URL: ${url.href}`);
      console.log(`[OpenRouter DEBUG] Model: ${body.model || 'NOT SET'}`);
      console.log(`[OpenRouter DEBUG] Messages count: ${body.messages?.length || 0}`);
      console.log(`[OpenRouter DEBUG] Max tokens: ${body.max_tokens || 'default'}`);
    }

    const options = {
      hostname: url.hostname,
      path: url.pathname,
      method: 'POST',
      timeout: 120000, // never hang generation forever on a stalled connection
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://swelldreams.app',
        'X-Title': 'SwellDreams'
      }
    };

    log.info(`Making OpenRouter request to ${endpoint}`);

    const req = https.request(options, (res) => {
      let data = '';

      // Debug: Log response status (header/body dumps gated behind DEBUG)
      console.log(`[OpenRouter] Response status: ${res.statusCode} ${res.statusMessage}`);
      if (LLM_DEBUG) {
        console.log(`[OpenRouter DEBUG] Response headers:`, JSON.stringify(res.headers).substring(0, 200));
      }

      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        // Debug: Log raw response (may contain generated content)
        if (LLM_DEBUG) {
          console.log(`[OpenRouter DEBUG] Raw response length: ${data.length} chars`);
          console.log(`[OpenRouter DEBUG] Raw response preview: ${data.substring(0, 500)}`);
        }

        try {
          // Use robust JSON extraction that handles SSE and malformed responses
          const parsed = extractJsonFromResponse(data);

          log.debug('OpenRouter response parsed successfully');

          if (parsed.error) {
            console.error(`[OpenRouter DEBUG] API returned error:`, parsed.error);
            reject(new Error(parsed.error.message || JSON.stringify(parsed.error) || 'OpenRouter API error'));
            return;
          }

          if (LLM_DEBUG) {
            console.log(`[OpenRouter DEBUG] Response parsed successfully, choices: ${parsed.choices?.length || 0}`);
          }
          resolve(parsed);
        } catch (e) {
          log.error('Failed to parse OpenRouter response:', e.message);
          log.debug('Raw response preview:', sanitizeForLog(data, 200));
          console.error(`[OpenRouter] Parse error: ${e.message}`);
          if (LLM_DEBUG) {
            console.error(`[OpenRouter DEBUG] Full raw response: ${data}`);
          }
          reject(new Error(`Failed to parse OpenRouter response: ${e.message}`));
        }
      });
    });

    activeRequests.add(req);
    req.on('close', () => activeRequests.delete(req));
    req.on('error', (err) => {
      console.error(`[OpenRouter] Request error: ${err.message} (code: ${err.code})`);
      if (LLM_DEBUG) console.error(`[OpenRouter DEBUG] Error stack: ${err.stack}`);
      reject(err);
    });
    req.on('timeout', () => {
      console.error('[OpenRouter] Request timed out');
      req.destroy(new Error('OpenRouter request timed out'));
    });
    req.write(bodyStr);
    req.end();
  });
}

/**
 * Generate text using OpenRouter
 * @param {Object} options - Generation options
 * @returns {Promise<{text: string, apiType: string}>}
 */
async function generateOpenRouter(options) {
  const { prompt, messages, systemPrompt, settings } = options;

  if (LLM_DEBUG) {
    console.log('[OpenRouter DEBUG] generateOpenRouter called');
    console.log(`[OpenRouter DEBUG] Has prompt: ${!!prompt}`);
    console.log(`[OpenRouter DEBUG] Has messages: ${!!messages} (${messages?.length || 0})`);
    console.log(`[OpenRouter DEBUG] Has systemPrompt: ${!!systemPrompt}`);
    console.log(`[OpenRouter DEBUG] Settings model: ${settings?.openRouterModel || 'NOT SET'}`);
    console.log(`[OpenRouter DEBUG] Settings API key present: ${!!settings?.openRouterApiKey}`);
  }

  if (!settings?.openRouterApiKey) {
    console.error('[OpenRouter] CRITICAL: No API key in settings!');
    if (LLM_DEBUG) {
      console.error('[OpenRouter DEBUG] Settings object keys:', Object.keys(settings || {}));
    }
    throw new Error('OpenRouter API key not found in settings');
  }

  if (!settings?.openRouterModel) {
    console.error('[OpenRouter DEBUG] WARNING: No model selected, using default');
  }

  // Build messages array — always honor systemPrompt, even when a structured
  // `messages` array is supplied (the builders keep the system prompt separate).
  const chatMessages = buildChatMessages(systemPrompt, prompt, messages, settings);

  if (LLM_DEBUG) console.log(`[OpenRouter DEBUG] Final messages count: ${chatMessages.length}`);

  const body = buildOpenRouterRequest(chatMessages, settings);
  if (LLM_DEBUG) console.log(`[OpenRouter DEBUG] Request body model: ${body.model}`);

  const response = await makeOpenRouterRequest('/chat/completions', settings.openRouterApiKey, body);

  // Extract text from response
  let text = '';
  if (response.choices && response.choices[0]) {
    const message = response.choices[0].message;
    text = message?.content || '';

    // Some models (like DeepSeek R1) return reasoning instead of content
    // Fall back to reasoning if content is empty
    if (text && message?.reasoning) noteReasoning(message.reasoning);
    if (!text && message?.reasoning) {
      console.log('[LLM] OpenRouter: Using reasoning field as content (model returned empty content)');
      text = message.reasoning;
    }
  }

  // Strip thinking/reasoning tags from output (common in reasoning models like Qwen, DeepSeek)
  if (text) {
    // Remove <think>...</think> and <thinking>...</thinking> blocks (kept for the 💭 display)
    noteReasoning((text.match(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi) || []).map(b => b.replace(/<\/?think(?:ing)?>/gi, '')).join('\n'));
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    // Clean up any leftover whitespace
    text = text.trim();
  }

  if (LLM_DEBUG) console.log('[LLM] OpenRouter extracted text:', text ? text.substring(0, 200) : '(empty)');

  // Trim incomplete sentences if enabled
  if (settings.trimIncompleteSentences !== false && text) {
    text = trimIncompleteSentences(text);
  }

  return { text, apiType: 'openrouter' };
}

/**
 * Test OpenRouter connection with API key
 * @param {string} apiKey - OpenRouter API key
 * @returns {Promise<{success: boolean, models: Array, error?: string}>}
 */
async function testOpenRouterConnection(apiKey) {
  try {
    const models = await fetchOpenRouterModels(apiKey);
    return { success: true, models };
  } catch (error) {
    console.error('[LLM] OpenRouter connection test failed:', error.message);
    return { success: false, models: [], error: error.message };
  }
}

// ============================================
// AI Horde Support
// ============================================
// AI Horde (aihorde.net) is a crowdsourced inference grid. Text generation is
// ASYNC: submit a job, then poll its status until a volunteer worker finishes.
// It speaks raw text-completion (KoboldAI param names) — not chat — so we flatten
// messages and apply the instruct template, same as the KoboldCpp path.

const HORDE_API_URL = 'https://aihorde.net/api/v2';
const HORDE_CLIENT_AGENT = 'SwellDreams:5.x:https://swelldreams.app';
const HORDE_ANON_KEY = '0000000000';

/**
 * Low-level AI Horde HTTP helper. Resolves { status, body } (body parsed JSON);
 * never throws on non-2xx so callers can branch on status.
 */
function hordeRequest(method, path, apiKey, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${HORDE_API_URL}${path}`);
    const bodyStr = body ? JSON.stringify(body) : null;
    const keyKind = (!apiKey || apiKey === HORDE_ANON_KEY) ? 'anonymous' : 'keyed';
    // Surface the exact upstream URL being hit so connection/generation traffic is
    // visible in the backend log (and whether a request even leaves the machine).
    console.log(`[Horde] → ${method} ${url.href} (${keyKind})`);
    const options = {
      hostname: url.hostname,
      path: url.pathname + url.search,
      method,
      timeout: 60000, // a stalled status poll must not hang the generation loop indefinitely
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'apikey': apiKey || HORDE_ANON_KEY,
        'Client-Agent': HORDE_CLIENT_AGENT
      }
    };
    if (bodyStr) options.headers['Content-Length'] = Buffer.byteLength(bodyStr);

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log(`[Horde] ← ${res.statusCode} ${method} ${url.pathname}`);
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
        } catch (e) {
          reject(new Error(`Failed to parse AI Horde response (HTTP ${res.statusCode})`));
        }
      });
    });
    activeRequests.add(req);
    req.on('close', () => activeRequests.delete(req));
    req.on('error', (err) => {
      // A network/DNS/TLS failure means the request never reached Horde — log it
      // explicitly so a blocked egress (firewall, no internet) is obvious.
      console.error(`[Horde] ✗ ${method} ${url.href} failed: ${err.message} (${err.code || 'no code'})`);
      reject(err);
    });
    req.on('timeout', () => {
      console.error(`[Horde] ✗ ${method} ${url.href} timed out`);
      req.destroy(new Error('AI Horde request timed out'));
    });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

/**
 * Fetch available text models from AI Horde, sorted by worker availability.
 * @returns {Promise<Array>} [{ id, name, count, queued, eta, performance }]
 */
/**
 * Best-effort prompt template inference from an AI Horde model name. Horde does not
 * expose the worker's chat template, but the model name reliably implies its family.
 * Returns one of the app's promptTemplate ids, or null if we can't tell (caller keeps
 * the current template). Order matters — check most-specific families first.
 */
function inferHordeTemplate(name) {
  if (!name || typeof name !== 'string') return null;
  const n = name.toLowerCase();
  // Strip the worker-backend prefix Horde prepends (e.g. "aphrodite/", "koboldcpp/").
  const s = n.includes('/') ? n.slice(n.indexOf('/') + 1) : n;

  if (/gemma[-_ ]?3/.test(s)) return 'gemma3';
  if (/gemma[-_ ]?2/.test(s)) return 'gemma2';
  if (/\bgemma\b/.test(s)) return 'gemma3';
  // Mistral v7 / Tekken-tokenizer models. Cydonia 24B is a Mistral-Small-24B
  // finetune and uses the [SYSTEM_PROMPT] block, unlike the older Cydonia 22B /
  // Nemo finetunes which keep the classic [INST]-only 'mistral' format.
  if (/tekken|mistral[-_ ]?(v?7|small[-_ ]?(3|24b)|2501|2503|2506)|magistral|devstral|cydonia[-_ ]?24b/.test(s)) return 'mistral-tekken';
  // Mistral family + the common Mistral-based RP finetunes
  if (/mistral|mixtral|nemo|cydonia|skyfall|magnum|miqu|codestral|pixtral|rocinante|unslop|patricide|mag[-_ ]?mell|lyra|dolphin[-_ ]?2\.[0-9]/.test(s)) return 'mistral';
  if (/qwen|qwq/.test(s)) return 'chatml';
  if (/llama[-_ ]?3|l3[-_ ]|llama3|hermes[-_ ]?3|hanami|anubis|euryale|nemotron|sao10k|stheno|lumimaid/.test(s)) return 'llama3';
  if (/llama[-_ ]?2|llama2|airoboros|mythomax|xwin/.test(s)) return 'llama';
  if (/vicuna/.test(s)) return 'vicuna';
  if (/alpaca/.test(s)) return 'alpaca';
  if (/chatml|yi[-_ ]|deepseek/.test(s)) return 'chatml';
  return null;
}

async function fetchHordeModels(apiKey) {
  console.log('[LLM] Fetching AI Horde text models...');
  const { status, body } = await hordeRequest('GET', '/status/models?type=text', apiKey);
  if (status !== 200 || !Array.isArray(body)) {
    throw new Error((body && body.message) || `AI Horde returned HTTP ${status}`);
  }
  const models = body
    .filter(m => m && m.name)
    .sort((a, b) => (b.count || 0) - (a.count || 0))
    .map(m => ({
      id: m.name,
      name: m.name,
      count: m.count || 0,
      queued: m.queued || 0,
      eta: m.eta || 0,
      performance: m.performance || 0,
      template: inferHordeTemplate(m.name)  // suggested promptTemplate (may be null)
    }));
  console.log(`[LLM] Fetched ${models.length} AI Horde text models`);
  return models;
}

/**
 * Test an AI Horde key — fetches the model list (always works, even anonymously)
 * and resolves the username for non-anonymous keys.
 */
async function testHordeConnection(apiKey) {
  try {
    const models = await fetchHordeModels(apiKey);
    let username = null;
    if (apiKey && apiKey !== HORDE_ANON_KEY) {
      try {
        const u = await hordeRequest('GET', '/find_user', apiKey);
        if (u.status === 200 && u.body && u.body.username) username = u.body.username;
      } catch (_) { /* key still usable for anonymous-tier gen; non-fatal */ }
    }
    return { success: true, models, username };
  } catch (error) {
    console.error('[LLM] AI Horde connection test failed:', error.message);
    return { success: false, models: [], error: error.message };
  }
}

/**
 * Map internal sampler settings to AI Horde's KoboldAI-style params object.
 */
function buildHordeParams(settings) {
  // AI Horde validates EVERY param against a strict range and rejects the whole
  // request (HTTP 400 "validation failed") if any is out of bounds — including
  // values KoboldCpp / llama.cpp accept happily (max_length < 16, top_k > 100,
  // rep_pen < 1, etc.). Clamp each to Horde's accepted range so a sampler profile
  // borrowed from a local backend can't silently break generation.
  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(Math.max(n, lo), hi);
  };

  const params = {
    max_context_length: Math.round(clamp(settings.contextTokens, 80, 32768, 4096)),
    max_length: Math.round(clamp(clampMaxTokens(settings.maxTokens) || 200, 16, 512, 200)),
    n: 1
  };

  if (settings.overrideSamplers !== false) {
    params.temperature = clamp(settings.temperature ?? 0.92, 0, 5, 0.92);
    params.top_p = clamp(settings.topP ?? 0.92, 0.001, 1, 0.92);
    params.top_k = Math.round(clamp(settings.topK ?? 0, 0, 100, 0));
    params.top_a = clamp(settings.topA ?? 0, 0, 1, 0);
    params.typical = clamp(settings.typicalP ?? 1, 0, 1, 1);
    params.tfs = clamp(settings.tfs ?? 1, 0, 1, 1);
    params.min_p = clamp(settings.minP ?? 0, 0, 1, 0);
    params.rep_pen = clamp(settings.repetitionPenalty ?? 1.05, 1, 3, 1.05);
    params.rep_pen_range = Math.round(clamp(settings.repPenRange ?? 1024, 0, 4096, 1024));
    params.rep_pen_slope = clamp(settings.repPenSlope ?? 1, 0, 10, 1);
    if (settings.samplerOrder && settings.samplerOrder.length > 0) {
      params.sampler_order = settings.samplerOrder;
    }
    if (settings.neutralizeSamplers) {
      params.temperature = 1; params.top_p = 1; params.top_k = 0; params.top_a = 0;
      params.typical = 1; params.tfs = 1; params.min_p = 0; params.rep_pen = 1;
    }
  }

  // Stop sequences — merge user-defined + template tokens (KoboldAI naming).
  const templateStops = getTemplateStopTokens(settings.promptTemplate);
  const userStops = settings.stopSequences || [];
  const allStops = [...new Set([...userStops, ...templateStops])];
  if (allStops.length > 0) params.stop_sequence = allStops;

  return params;
}

/**
 * Generate text via AI Horde (submit async job, then poll to completion).
 * @returns {Promise<{text: string, apiType: string}>}
 */
async function generateHorde(options) {
  const { prompt, messages, systemPrompt, settings } = options;
  const apiKey = settings.hordeApiKey || HORDE_ANON_KEY;
  // Entry marker — if you DON'T see this when sending, the request was blocked
  // upstream by the "LLM configured" gate, not by Horde or the network.
  console.log(`[Horde] generateHorde() entered — model="${settings.hordeModel || '(any)'}", key=${apiKey === HORDE_ANON_KEY ? 'anonymous' : 'keyed'}, endpoint=${HORDE_API_URL}`);

  // Flatten chat messages → raw prompt and apply the instruct template.
  let userPrompt = prompt || '';
  if (!userPrompt && messages && messages.length > 0) {
    userPrompt = messages.map(m => {
      if (m.role === 'system') return m.content;
      if (m.role === 'user') return `User: ${m.content}`;
      if (m.role === 'assistant') return `Assistant: ${m.content}`;
      return m.content;
    }).join('\n');
  }
  const fullPrompt = wrapWithTemplate(systemPrompt, userPrompt, settings.promptTemplate);

  const requestBody = {
    prompt: fullPrompt,
    params: buildHordeParams(settings),
    trusted_workers: false
  };
  // Empty/absent models = "any available worker".
  if (settings.hordeModel) requestBody.models = [settings.hordeModel];

  // 1. Submit the async job.
  const submit = await hordeRequest('POST', '/generate/text/async', apiKey, requestBody);
  if (submit.status !== 202 || !submit.body || !submit.body.id) {
    // Horde puts per-field reasons in `errors`; include both so a 400 validation
    // failure names the offending param instead of just "validation failed".
    const parts = [];
    if (submit.body && submit.body.message) parts.push(submit.body.message);
    if (submit.body && submit.body.errors) parts.push(JSON.stringify(submit.body.errors));
    const msg = parts.join(' — ') || `HTTP ${submit.status}`;
    console.error(`[Horde] ✗ generate rejected (HTTP ${submit.status}): ${msg}`);
    console.error(`[Horde] params sent: ${JSON.stringify(requestBody.params)}`);
    throw new Error(`AI Horde request rejected: ${msg}`);
  }
  const jobId = submit.body.id;
  log.info(`[Horde] Submitted text job ${jobId}`);

  // 2. Poll until done / faulted / timeout.
  const POLL_MS = 2000;
  const MAX_MS = (Number(settings.hordeTimeout) || 180) * 1000;
  const started = Date.now();
  let text = '';
  while (true) {
    await new Promise(r => setTimeout(r, POLL_MS));
    const status = await hordeRequest('GET', `/generate/text/status/${jobId}`, apiKey);
    if (status.status === 404) {
      throw new Error('AI Horde job expired or was cancelled');
    } else if (status.status === 200) {
      const s = status.body || {};
      if (s.faulted) throw new Error('AI Horde generation faulted (worker error)');
      if (s.done) {
        const gen = (s.generations && s.generations[0]) || null;
        text = gen ? (gen.text || '') : '';
        if (gen && gen.model) log.info(`[Horde] Job ${jobId} fulfilled by ${gen.model}`);
        break;
      }
    }
    if (Date.now() - started > MAX_MS) {
      try { await hordeRequest('DELETE', `/generate/text/status/${jobId}`, apiKey); } catch (_) {}
      throw new Error(`AI Horde timed out after ${Math.round(MAX_MS / 1000)}s waiting for a worker`);
    }
  }

  // Strip reasoning tags then trim (kept for the 💭 display).
  noteReasoning((String(text || '').match(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi) || []).map(b => b.replace(/<\/?think(?:ing)?>/gi, '')).join('\n'));
  text = (text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();
  if (settings.trimIncompleteSentences !== false && text) {
    text = trimIncompleteSentences(text);
  }

  return { text, apiType: 'aihorde' };
}

// ============================================
// llama.cpp Native Support
// ============================================

/**
 * Build request body for llama.cpp native /completion endpoint
 * Maps internal settings to llama.cpp parameter names
 * @param {string} prompt - The formatted prompt text
 * @param {Object} settings - LLM settings
 * @returns {Object} - Request body for llama.cpp /completion
 */
function buildLlamaCppRequest(prompt, settings) {
  const body = {
    prompt: prompt,
    n_predict: clampMaxTokens(settings.maxTokens),
    cache_prompt: true,
    special: true  // Parse special tokens (e.g. <start_of_turn>) in template-wrapped prompts
  };

  // --- Generation / tokenization controls (NOT samplers) ---
  // EOS control: ignore_eos=true forbids the model's end token (run to limit/stop)
  body.ignore_eos = !!settings.banEosToken;
  if (typeof settings.seed === 'number' && settings.seed >= 0) body.seed = settings.seed;
  if (typeof settings.nKeep === 'number' && (settings.nKeep > 0 || settings.nKeep === -1)) {
    body.n_keep = settings.nKeep; // retain leading prompt tokens (e.g. char card) on overflow
  }

  // Stop sequences — merge user-defined + template-specific stop tokens
  const templateStops = getTemplateStopTokens(settings.promptTemplate);
  const userStops = settings.stopSequences || [];
  const allStops = [...new Set([...userStops, ...templateStops])];
  if (allStops.length > 0) {
    body.stop = allStops;
  }

  // Grammar (GBNF)
  if (settings.grammar && settings.grammar.trim()) {
    body.grammar = settings.grammar.trim();
  }

  // Token bans — llama.cpp uses numeric token IDs via logit_bias (no string bans).
  // Combine the explicit logitBias pairs with any numeric bannedTokens entries.
  const llamaBias = toLlamaLogitBias(settings.logitBias) || [];
  if (Array.isArray(settings.bannedTokens)) {
    for (const t of settings.bannedTokens) {
      if (/^\d+$/.test(String(t).trim())) llamaBias.push([parseInt(t), false]);
    }
  }
  // Directive-echo fence ban (default ON; settings.banFenceEcho=false to disable): every injected
  // directive block is fenced with '===', which is a DEDICATED token in Mistral/Tekken-family
  // vocabs ('===' → one token; '2+2=4' / 'a=b' use different '=' tokens — verified via /tokenize).
  // Banning it makes a fenced-block regurgitation UNSAMPLEABLE instead of stripped after the fact.
  // String entries are tokenized server-side, so this stays correct across models; prose, device
  // tags and math are untouched (A/B verified: identical outputs, tag compliance unchanged).
  if (settings.banFenceEcho !== false) {
    llamaBias.push(['===', false], [' ===', false]);
  }
  if (llamaBias.length) body.logit_bias = llamaBias;

  // --- Samplers ---
  // Skipped entirely when overrideSamplers is false, so the server's launched
  // sampler profile governs (e.g. llama-server / LlamaHerder configured upstream).
  if (settings.overrideSamplers !== false) {
    body.temperature = settings.temperature ?? 0.92;
    body.top_k = settings.topK ?? 0;
    body.top_p = settings.topP ?? 0.92;
    body.min_p = settings.minP ?? 0.08;
    body.typical_p = settings.typicalP ?? 1;
    body.tfs_z = settings.tfs ?? 1;
    body.top_a = settings.topA ?? 0;
    body.repeat_penalty = settings.repetitionPenalty ?? 1.05;
    body.repeat_last_n = settings.repPenRange ?? 2048;
    body.frequency_penalty = settings.frequencyPenalty ?? 0;
    body.presence_penalty = settings.presencePenalty ?? 0;

    // Top N-Sigma (llama.cpp field: top_n_sigma)
    if (settings.topNsigma && settings.topNsigma > 0) {
      body.top_n_sigma = settings.topNsigma;
    }

    // Mirostat
    if (settings.mirostat && settings.mirostat > 0) {
      body.mirostat = settings.mirostat;
      body.mirostat_tau = settings.mirostatTau || 5;
      body.mirostat_eta = settings.mirostatEta || 0.1;
    }

    // Dynamic Temperature
    if (settings.dynaTempRange && settings.dynaTempRange > 0) {
      body.dynatemp_range = settings.dynaTempRange;
      body.dynatemp_exponent = settings.dynaTempExponent || 1;
    }

    // DRY repetition penalty
    if (settings.dryMultiplier && settings.dryMultiplier > 0) {
      body.dry_multiplier = settings.dryMultiplier;
      body.dry_base = settings.dryBase || 1.75;
      body.dry_allowed_length = settings.dryAllowedLength || 2;
      // llama.cpp semantics differ from KoboldCpp: 0 DISABLES dry there (kobold
      // scans the whole context on 0). Translate 0/unset to a long window so profiles
      // written against kobold behave the same on llama-server. Not -1: current
      // llama-server rejects negative values (HTTP 400), and not INT_MAX: it sizes a
      // buffer by this number. 32768 tokens covers the whole context up to 32K.
      body.dry_penalty_last_n = settings.dryPenaltyLastN > 0 ? settings.dryPenaltyLastN : 32768;
      if (settings.drySequenceBreakers && settings.drySequenceBreakers.length > 0) {
        body.dry_sequence_breakers = settings.drySequenceBreakers;
      }
    }

    // XTC (Exclude Top Choices)
    if (settings.xtcProbability && settings.xtcProbability > 0) {
      body.xtc_probability = settings.xtcProbability;
      body.xtc_threshold = settings.xtcThreshold || 0.1;
    }

    // Adaptive-P (0 = off)
    if (settings.adaptiveTarget && settings.adaptiveTarget > 0) {
      body.adaptive_target = settings.adaptiveTarget;
      body.adaptive_decay = settings.adaptiveDecay ?? 0.9;
    }

    // SillyTavern-parity extras — min_keep is native to llama.cpp; temperature_last matches its default
    // sampler order; skew / no_repeat_ngram_size are sent for servers that accept them (ignored otherwise).
    if (settings.minKeep && settings.minKeep > 0) body.min_keep = settings.minKeep;
    if (settings.temperatureLast) body.temperature_last = true;
    if (settings.noRepeatNgramSize && settings.noRepeatNgramSize > 0) body.no_repeat_ngram_size = settings.noRepeatNgramSize;
    if (settings.skew) body.skew = settings.skew;

    // Neutralize samplers if requested
    if (settings.neutralizeSamplers) {
      body.temperature = 1;
      body.top_p = 1;
      body.top_k = 0;
      body.typical_p = 1;
      body.min_p = 0;
      body.tfs_z = 1;
      body.top_a = 0;
      body.top_n_sigma = 0;
      body.repeat_penalty = 1;
      body.frequency_penalty = 0;
      body.presence_penalty = 0;
      delete body.dry_multiplier;
      delete body.xtc_probability;
      delete body.adaptive_target;
    }
  }

  return body;
}

/**
 * Check if llama.cpp should use chat completion mode (Jinja server-side templating)
 */
function useLlamaCppChat(settings) {
  // Drive chat-vs-text from the chosen completion type, not just the URL string. detectApiType
  // honors an explicit apiType ('chat_completion' -> /v1/chat/completions so llama.cpp applies the
  // model's native template; 'text_completion' -> /completion with manual wrapping) and only
  // falls back to URL sniffing when apiType is 'auto'. This makes the Model-tab selection actually
  // take effect for llama.cpp instead of requiring the chat path to be hand-typed into the URL.
  return detectApiType(settings.llmUrl, settings.apiType) === 'chat_completion';
}

// The marker that opens a reply with thinking already finished, when the server's model is a thinking model
// ('' for any other). Such a template opens every reply inside a <think> block; without the closing marker
// the model writes its reasoning as the reply.
function noThinkMarker(caps) {
  const t = caps?.chatTemplate || '';
  if (!/<think>/.test(t)) return '';
  return /<think>(?:\\n|\n){2}<\/think>/.test(t) ? '<think>\n\n</think>\n\n' : '<think></think>';
}

// Chat or text for this llama.cpp server. On 'auto' a thinking model goes through the chat endpoint, where
// its own template honours the thinking switch.
async function pickLlamaCppChat(settings, baseUrl) {
  if (useLlamaCppChat(settings)) return true;
  if (settings.apiType && settings.apiType !== 'auto') return false;
  return !!noThinkMarker(await getLlamaCppCaps(baseUrl));
}

// Text mode: our own ChatML wrapping has to switch thinking off itself.
async function closeThinking(fullPrompt, template, baseUrl) {
  return template === 'chatml' ? fullPrompt + noThinkMarker(await getLlamaCppCaps(baseUrl)) : fullPrompt;
}

/**
 * Build chat messages array, handling models that don't support system role
 * (e.g. Gemma 2) by merging system content into the first user message.
 */
function buildChatMessages(systemPrompt, prompt, messages, settings) {
  // Default to a real system role. Most OpenAI-compatible / OpenRouter endpoints support it; only
  // demote to a user turn when detection explicitly set supportsSystemRole=false (e.g. Gemma 2 via
  // llama.cpp). Previously undefined (any endpoint that never ran llama.cpp detection) fell through
  // to the demoted path, sending the whole system prompt as a user turn + a fake assistant ack.
  const supportsSystem = settings.supportsSystemRole !== false;
  let chatMessages = [];

  if (systemPrompt) {
    if (supportsSystem) {
      chatMessages.push({ role: 'system', content: systemPrompt });
    } else {
      // Models without system role (e.g. Gemma): send instructions as a user turn
      // with a model acknowledgment, so the model treats them as established context
      chatMessages.push({ role: 'user', content: systemPrompt });
      chatMessages.push({ role: 'assistant', content: 'Understood. I will follow these instructions.' });
    }
  }

  if (messages && messages.length > 0) {
    chatMessages = chatMessages.concat(messages);
  } else if (prompt) {
    chatMessages.push({ role: 'user', content: prompt });
  }

  return chatMessages;
}

/**
 * Get the llama.cpp base URL (strips any endpoint path)
 */
function getLlamaCppBaseUrl(url) {
  return url
    .replace(/\/v1\/chat\/completions.*$/, '')
    .replace(/\/v1\/completions.*$/, '')
    .replace(/\/completion.*$/, '')
    .replace(/\/?$/, '');
}

/**
 * Infer whether a model supports a dedicated system role from its chat
 * template family, used as a fallback when the server's /props does not
 * expose chat_template_caps.supports_system_role. Gemma is the notable
 * family that has NO system role; ChatML / Llama3 / Mistral-v3+ do support it.
 * Defaults to true (the common case) when the template is unknown.
 * @param {string} chatTemplate - Raw chat_template string or family name
 * @returns {boolean}
 */
function inferSystemRoleSupport(chatTemplate) {
  const t = (chatTemplate || '').toLowerCase();
  if (!t) return true; // unknown — assume system role works (most models do)
  // Gemma templates have no system role
  if (t === 'gemma' || t === 'gemma2' || t === 'gemma3' || t.includes('<start_of_turn>')) {
    return false;
  }
  return true;
}

/**
 * Fetch llama.cpp server capabilities from /props (cached per base URL)
 */
async function getLlamaCppCaps(baseUrl, maxAgeMs = LLAMACPP_CAPS_TTL_MS) {
  if (llamaCppCapsCache && llamaCppCapsCacheUrl === baseUrl && (Date.now() - llamaCppCapsCacheTime) < maxAgeMs) {
    return llamaCppCapsCache;
  }
  try {
    const propsResult = await makeRequest(`${baseUrl}/props`, 'GET');
    if (propsResult) {
      const tmpl = propsResult.chat_template || propsResult.chatTemplate || '';
      const prevCaps = llamaCppCapsCache;
      llamaCppCapsCache = {
        // Prefer the server-reported cap; fall back to template-family inference
        // (not a blanket false) when chat_template_caps is absent.
        supportsSystemRole: propsResult.chat_template_caps?.supports_system_role
          ?? inferSystemRoleSupport(tmpl),
        chatTemplate: tmpl,
        modelAlias: propsResult.model_alias || '',
        nCtx: propsResult.default_generation_settings?.n_ctx ?? propsResult.n_ctx ?? 0,
        totalSlots: Number(propsResult.total_slots) || 0,
      };
      const capsChanged = !prevCaps || llamaCppCapsCacheUrl !== baseUrl || prevCaps.modelAlias !== llamaCppCapsCache.modelAlias
        || prevCaps.chatTemplate !== llamaCppCapsCache.chatTemplate || prevCaps.totalSlots !== llamaCppCapsCache.totalSlots;
      llamaCppCapsCacheUrl = baseUrl;
      llamaCppCapsCacheTime = Date.now();
      if (capsChanged) console.log(`[LLM] Cached llama.cpp caps: model=${llamaCppCapsCache.modelAlias}, slots=${llamaCppCapsCache.totalSlots}, supportsSystemRole=${llamaCppCapsCache.supportsSystemRole}, template=${llamaCppCapsCache.chatTemplate}`);
      return llamaCppCapsCache;
    }
  } catch (e) {
    console.log(`[LLM] Failed to fetch llama.cpp caps: ${e.message}`);
  }
  // Unknown template — assume system role works (the common case) rather than
  // forcing the system prompt into a user turn for every model.
  return { supportsSystemRole: inferSystemRoleSupport(''), chatTemplate: '', modelAlias: '' };
}

/**
 * llama.cpp slot router. Each server slot keeps its own prompt cache, and with no slot preference
 * the server falls back to LRU — so a 500-token side task lands on the main chat's slot and the
 * next chat turn re-reads its whole ~4k prompt. We pin instead ("id_slot"): a request goes back to
 * the idle slot whose last prompt shares the longest prefix with it; a prompt with no family yet
 * takes an empty/stale slot, else the least-recently-used one — never the slot holding the longest
 * live prompt (the main chat). Returns null (server decides) when the server has <2 slots, every
 * slot is busy, /props is unreachable, or settings.slotPinning === false.
 */
const llamaSlotTables = new Map(); // baseUrl -> { model, slots: [{ prompt, lastUsed, busy }] }
const LLAMA_SLOT_STALE_MS = 15 * 60 * 1000;
const LLAMA_SLOT_MIN_SHARED_CHARS = 400;
const LLAMA_SLOT_CAPS_MAX_AGE_MS = 5000; // short: a pinned id on a reloaded server with fewer slots would wait forever

function commonPrefixLength(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

async function acquireLlamaSlot(baseUrl, fullPrompt, settings) {
  try {
    if (settings && settings.slotPinning === false) return null;
    const caps = await getLlamaCppCaps(baseUrl, LLAMA_SLOT_CAPS_MAX_AGE_MS);
    const total = caps.totalSlots || 0;
    if (total < 2 || !fullPrompt) return null;

    let table = llamaSlotTables.get(baseUrl);
    if (!table || table.model !== caps.modelAlias || table.slots.length !== total) {
      // New server / model swap / slot-count change: its caches are gone, so is our picture of them.
      table = { model: caps.modelAlias, slots: Array.from({ length: total }, () => ({ prompt: '', lastUsed: 0, busy: 0 })) };
      llamaSlotTables.set(baseUrl, table);
    }
    const now = Date.now();
    const live = (s) => s.prompt && (now - s.lastUsed) < LLAMA_SLOT_STALE_MS;
    const idle = table.slots.map((s, id) => ({ s, id })).filter(x => x.s.busy === 0);
    if (!idle.length) return null;

    let pick = null, how = 'family', shared = 0;
    for (const x of idle) {
      if (!live(x.s)) continue;
      const c = commonPrefixLength(x.s.prompt, fullPrompt);
      if (c >= LLAMA_SLOT_MIN_SHARED_CHARS && c > shared) { shared = c; pick = x; }
    }
    if (!pick) {
      how = 'empty';
      pick = idle.filter(x => !live(x.s)).sort((a, b) => a.s.lastUsed - b.s.lastUsed)[0] || null;
    }
    if (!pick) {
      how = 'lru';
      let longest = null;
      for (const s of table.slots) if (live(s) && (!longest || s.prompt.length > longest.prompt.length)) longest = s;
      const evictable = idle.filter(x => x.s !== longest);
      pick = (evictable.length ? evictable : idle).sort((a, b) => a.s.lastUsed - b.s.lastUsed)[0];
    }

    const slot = pick.s;
    slot.prompt = fullPrompt;
    slot.lastUsed = now;
    slot.busy++;
    console.log(`[LLM] Slot ${pick.id}/${total} (${how}${how === 'family' ? `, ${shared} of ${fullPrompt.length} chars shared` : ''})`);
    let released = false;
    return {
      id: pick.id,
      release(failed) {
        if (released) return;
        released = true;
        slot.busy = Math.max(0, slot.busy - 1);
        // A failed request may mean the server was reloaded under us — re-read /props next time.
        if (failed) llamaCppCapsCacheTime = 0;
      },
    };
  } catch (e) {
    return null; // routing is an optimisation; it must never break generation
  }
}

/**
 * Last-known server context size for a llama.cpp URL, from the /props caps
 * cache. Sync and stale-tolerant (age is ignored — for clamping, a stale n_ctx
 * beats none): returns 0 when the cache has never been warmed for this URL.
 */
function getKnownServerContext(llmUrl) {
  if (!llmUrl) return 0;
  try {
    if (llamaCppCapsCache && llamaCppCapsCacheUrl === getLlamaCppBaseUrl(llmUrl)) {
      return llamaCppCapsCache.nCtx || 0;
    }
  } catch (e) { /* unknown URL shape — no hint */ }
  return 0;
}

/**
 * Generate text using llama.cpp — routes to /v1/chat/completions (Jinja) or /completion (manual template)
 * @param {Object} options - Generation options
 * @returns {Promise<{text: string, apiType: string}>}
 */
async function generateLlamaCpp(options) {
  const { prompt, messages, systemPrompt, settings } = options;

  if (!settings.llmUrl) {
    throw new Error('llama.cpp URL not configured');
  }

  const baseUrl = getLlamaCppBaseUrl(settings.llmUrl);

  // Jinja mode: use /v1/chat/completions — llama.cpp applies the model's chat template
  if (await pickLlamaCppChat(settings, baseUrl)) {
    // Auto-detect system role support if not explicitly set
    let effectiveSettings = settings;
    if (settings.supportsSystemRole === undefined) {
      const caps = await getLlamaCppCaps(baseUrl);
      effectiveSettings = { ...settings, supportsSystemRole: caps.supportsSystemRole };
    }
    const chatMessages = buildChatMessages(systemPrompt, prompt, messages, effectiveSettings);

    const requestBody = buildChatCompletionRequest(chatMessages, effectiveSettings);
    const endpoint = `${baseUrl}/v1/chat/completions`;
    log.info(`Making llama.cpp chat request to ${endpoint}`);

    const response = await makeRequest(endpoint, requestBody);
    let text = extractGeneratedText(response, 'chat_completion');

    if (settings.trimIncompleteSentences !== false && text) {
      text = trimIncompleteSentences(text);
    }

    return { text: text?.trim() || '', apiType: 'llamacpp' };
  }

  // Text completion mode: use /completion with manual template wrapping
  let userPrompt = prompt || '';
  if (!userPrompt && messages && messages.length > 0) {
    userPrompt = messages.map(m => {
      if (m.role === 'system') return m.content;
      if (m.role === 'user') return `User: ${m.content}`;
      if (m.role === 'assistant') return `Assistant: ${m.content}`;
      return m.content;
    }).join('\n');
  }

  // Resolve template — if 'jinja' or 'none', auto-detect from server
  let template = settings.promptTemplate;
  if (!template || template === 'none' || template === 'jinja') {
    const caps = await getLlamaCppCaps(baseUrl);
    const tmplLower = (caps.chatTemplate || '').toLowerCase();
    if (tmplLower === 'gemma' || caps.chatTemplate.includes('<start_of_turn>')) {
      template = caps.supportsSystemRole ? 'gemma3' : 'gemma2';
    } else if (tmplLower === 'chatml' || caps.chatTemplate.includes('<|im_start|>')) {
      template = 'chatml';
    } else if (tmplLower === 'llama3' || caps.chatTemplate.includes('<|start_header_id|>')) {
      template = 'llama3';
    } else if (tmplLower === 'llama2') {
      template = 'llama';
    } else if (tmplLower === 'mistral-tekken' || caps.chatTemplate.includes('[SYSTEM_PROMPT]')) {
      template = 'mistral-tekken';
    } else if (tmplLower === 'mistral' || caps.chatTemplate.includes('[INST]')) {
      template = 'mistral';
    } else if (tmplLower) {
      template = 'chatml'; // safe fallback
    }
    if (template !== settings.promptTemplate) {
      console.log(`[LLM] Resolved template '${settings.promptTemplate}' → '${template}' from server props`);
    }
  }

  const fullPrompt = await closeThinking(wrapWithTemplate(systemPrompt, userPrompt, template), template, baseUrl);
  // See the streaming path: n_keep protects the templated system head from
  // front-truncation on context overflow (unset -> model amnesia + "# Scene Restart").
  const nKeepText = (typeof settings.nKeep === 'number' && (settings.nKeep > 0 || settings.nKeep === -1))
    ? settings.nKeep
    : (systemPrompt ? Math.ceil((fullPrompt.length - userPrompt.length + 16) / 3.2) : 0);
  const requestBody = buildLlamaCppRequest(fullPrompt, { ...settings, promptTemplate: template, nKeep: nKeepText });

  const endpoint = `${baseUrl}/completion`;
  log.info(`Making llama.cpp text request to ${endpoint} (template: ${template || 'none'})`);
  console.log(`[LLM] Stop tokens: ${JSON.stringify(requestBody.stop || [])}`);

  const slotLease = await acquireLlamaSlot(baseUrl, fullPrompt, settings);
  if (slotLease) requestBody.id_slot = slotLease.id;
  let response;
  try {
    response = await makeRequest(endpoint, requestBody);
    if (slotLease) slotLease.release(false);
  } catch (e) {
    if (slotLease) slotLease.release(true);
    throw e;
  }

  // llama.cpp returns { content: "generated text", stop: true, ... }
  let text = '';
  if (response.content !== undefined) {
    text = response.content;
  } else {
    throw new Error('Could not extract generated text from llama.cpp response');
  }

  if (settings.trimIncompleteSentences !== false && text) {
    text = trimIncompleteSentences(text);
  }

  return { text: text.trim(), apiType: 'llamacpp' };
}

module.exports = {
  DEFAULT_SETTINGS,
  getPromptLog,
  detectApiType,
  generate,
  generateStream,
  takeReasoning,
  noteReasoning,
  testConnection,
  abortAllRequests,
  getKnownServerContext,
  // OpenRouter
  OPENROUTER_API_URL,
  fetchOpenRouterModels,
  buildOpenRouterRequest,
  generateOpenRouter,
  testOpenRouterConnection,
  // AI Horde
  HORDE_API_URL,
  fetchHordeModels,
  inferHordeTemplate,
  buildHordeParams,
  generateHorde,
  testHordeConnection,
  // request builders (exported for testing)
  buildTextCompletionRequest,
  // llama.cpp
  buildLlamaCppRequest,
  generateLlamaCpp
};
