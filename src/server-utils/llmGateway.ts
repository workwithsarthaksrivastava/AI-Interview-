import { Type, ThinkingLevel } from '@google/genai';
import { getGeminiClient } from './db.js';

export interface LlmGatewayResponse<T = any> {
  success: boolean;
  data?: T;
  text?: string;
  provider: 'gemini' | 'groq' | 'fallback';
  modelUsed: string;
  latencyMs: number;
  bothModelsFailed?: boolean;
  error?: string;
  failoverNotice?: string;
}

// In-memory status of providers for smart routing and diagnostics
const providerState = {
  geminiFailCount: 0,
  geminiLastFailedAt: 0,
  geminiLastError: '',
  groqFailCount: 0,
  groqLastFailedAt: 0,
  groqLastError: '',
  lastUsedProvider: 'none',
  lastFailoverNotice: '',
  lastSuccessModel: '',
  totalGeminiSuccess: 0,
  totalGroqSuccess: 0
};

// Prioritized list of verified Groq models (qwen/qwen3.8-27b verified blazing fast ~290ms for this account)
const GROQ_PRIMARY_MODELS = [
  'qwen/qwen3.8-27b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'allam-2-7b'
];

/**
 * Robust JSON extractor that handles markdown code blocks or conversational wrappers.
 */
export function safeExtractJson<T = any>(text: string): T {
  let clean = text.trim();
  // Strip code fences ```json ... ``` or ``` ... ```
  clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return JSON.parse(clean);
  } catch (err) {
    // Attempt to locate JSON array or object
    const startObj = clean.indexOf('{');
    const endObj = clean.lastIndexOf('}');
    if (startObj !== -1 && endObj !== -1 && endObj > startObj) {
      try {
        return JSON.parse(clean.slice(startObj, endObj + 1));
      } catch {
        // ignore and try array
      }
    }
    const startArr = clean.indexOf('[');
    const endArr = clean.lastIndexOf(']');
    if (startArr !== -1 && endArr !== -1 && endArr > startArr) {
      return JSON.parse(clean.slice(startArr, endArr + 1));
    }
    throw err;
  }
}

/**
 * Returns real-time health and availability of both Gemini and Groq keys.
 */
export function getLlmGatewayStatus() {
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasGroqKey = Boolean(process.env.GROQ_API_KEY?.trim());

  const now = Date.now();
  const isGeminiCoolingDown = (now - providerState.geminiLastFailedAt < 90000) && providerState.geminiFailCount >= 1;
  const isGroqCoolingDown = (now - providerState.groqLastFailedAt < 90000) && providerState.groqFailCount >= 2;

  let activePrimary = 'gemini';
  if (hasGroqKey && (!hasGeminiKey || isGeminiCoolingDown)) {
    activePrimary = 'groq';
  }

  return {
    gemini: {
      configured: hasGeminiKey,
      status: hasGeminiKey ? (isGeminiCoolingDown ? 'high_demand_503' : 'ready') : 'missing_key',
      failCount: providerState.geminiFailCount,
      lastFailedAt: providerState.geminiLastFailedAt ? new Date(providerState.geminiLastFailedAt).toISOString() : null,
      lastError: providerState.geminiLastError || null,
      totalSuccess: providerState.totalGeminiSuccess
    },
    groq: {
      configured: hasGroqKey,
      status: hasGroqKey ? (isGroqCoolingDown ? 'cooldown' : 'ready') : 'missing_key',
      failCount: providerState.groqFailCount,
      lastFailedAt: providerState.groqLastFailedAt ? new Date(providerState.groqLastFailedAt).toISOString() : null,
      lastError: providerState.groqLastError || null,
      totalSuccess: providerState.totalGroqSuccess
    },
    activePrimary,
    lastUsedProvider: providerState.lastUsedProvider,
    lastSuccessModel: providerState.lastSuccessModel,
    lastFailoverNotice: providerState.lastFailoverNotice || null
  };
}

/**
 * Call Groq API with automatic fallback across available Groq models.
 */
export async function callGroqChat(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  jsonMode = true,
  timeoutMs = 6000,
  maxTokens = 1200
): Promise<{ text: string; model: string }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured in environment');
  }

  let lastErr = new Error('Groq call failed');

  for (const model of GROQ_PRIMARY_MODELS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.3,
          max_tokens: maxTokens,
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {})
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        // If 404 model not found, try next model immediately
        if (res.status === 404 || errorText.includes('model_not_found')) {
          continue;
        }
        throw new Error(`Groq HTTP ${res.status}: ${errorText.slice(0, 200)}`);
      }

      const json = await res.json();
      const content = json.choices?.[0]?.message?.content || '';
      if (!content.trim()) {
        continue;
      }

      return { text: content, model };
    } catch (err: any) {
      clearTimeout(timeoutId);
      lastErr = err;
      // Continue to next model if available
    }
  }

  throw lastErr;
}

/**
 * Call Gemini API with timeout protection and low thinking latency.
 */
export async function callGeminiGenerate(
  systemInstruction: string,
  userPrompt: string,
  responseSchema?: any,
  timeoutMs = 6000
): Promise<{ text: string; model: string }> {
  const gemini = getGeminiClient();
  if (!gemini) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const model = 'gemini-3.8-flash';
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('Gemini request timed out (high demand)')), timeoutMs);
  });

  const apiPromise = gemini.models.generateContent({
    model,
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    config: {
      systemInstruction,
      temperature: 0.3,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      ...(responseSchema ? { responseSchema } : {})
    }
  });

  const response: any = await Promise.race([apiPromise, timeoutPromise]);
  const text = response.text || '';
  if (!text.trim()) {
    throw new Error('Empty response from Gemini');
  }

  return { text, model };
}

/**
 * Robust Dual-Model JSON Generation with Seamless Two-Way Failover:
 * Gemini (503/Timeout) -> Groq OR Groq (Cooldown/Fail) -> Gemini.
 * If both fail, cleanly surfaces a unified warning.
 */
export async function generateDualLlmJson<T = any>(params: {
  systemPrompt: string;
  userPrompt: string;
  geminiSchema?: any;
  timeoutMs?: number;
  maxTokens?: number;
}): Promise<LlmGatewayResponse<T>> {
  const { systemPrompt, userPrompt, geminiSchema, timeoutMs = 6000, maxTokens = 1200 } = params;
  const startTime = Date.now();

  const now = Date.now();
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasGroqKey = Boolean(process.env.GROQ_API_KEY?.trim());

  if (!hasGeminiKey && !hasGroqKey) {
    const errorMsg = 'Both Gemini and Groq AI models are not configured. Please set GEMINI_API_KEY or GROQ_API_KEY.';
    return {
      success: false,
      bothModelsFailed: true,
      provider: 'fallback',
      modelUsed: 'none',
      latencyMs: Date.now() - startTime,
      error: errorMsg
    };
  }

  // Determine initial preferred provider:
  // If Gemini has failed recently (e.g. 503 high demand spike in the past 90s),
  // immediately start with Groq so the user doesn't wait for a failing Gemini request!
  const isGeminiCoolingDown = (now - providerState.geminiLastFailedAt < 90000) && providerState.geminiFailCount >= 1;
  const preferGroqFirst = hasGroqKey && (!hasGeminiKey || isGeminiCoolingDown);

  const executionOrder: Array<'gemini' | 'groq'> = preferGroqFirst
    ? (hasGeminiKey ? ['groq', 'gemini'] : ['groq'])
    : (hasGroqKey ? ['gemini', 'groq'] : ['gemini']);

  const errors: string[] = [];
  let failoverNotice = '';

  for (let i = 0; i < executionOrder.length; i++) {
    const provider = executionOrder[i];
    const attemptStart = Date.now();

    try {
      if (provider === 'gemini') {
        const { text, model } = await callGeminiGenerate(systemPrompt, userPrompt, geminiSchema, timeoutMs);
        const parsed = safeExtractJson<T>(text);

        providerState.geminiFailCount = 0;
        providerState.lastUsedProvider = 'gemini';
        providerState.lastSuccessModel = model;
        providerState.totalGeminiSuccess++;

        return {
          success: true,
          data: parsed,
          provider: 'gemini',
          modelUsed: model,
          latencyMs: Date.now() - attemptStart,
          failoverNotice: failoverNotice || undefined
        };
      } else if (provider === 'groq') {
        const messages = [
          {
            role: 'system' as const,
            content: `${systemPrompt}\n\nIMPORTANT: You must respond ONLY with valid, raw JSON conforming strictly to the requested schema. No conversational preamble.`
          },
          {
            role: 'user' as const,
            content: userPrompt
          }
        ];

        const { text, model } = await callGroqChat(messages, true, timeoutMs, maxTokens);
        const parsed = safeExtractJson<T>(text);

        providerState.groqFailCount = 0;
        providerState.lastUsedProvider = 'groq';
        providerState.lastSuccessModel = model;
        providerState.totalGroqSuccess++;

        return {
          success: true,
          data: parsed,
          provider: 'groq',
          modelUsed: model,
          latencyMs: Date.now() - attemptStart,
          failoverNotice: failoverNotice || undefined
        };
      }
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      errors.push(`${provider}: ${errMsg}`);

      if (provider === 'gemini') {
        providerState.geminiFailCount++;
        providerState.geminiLastFailedAt = Date.now();
        providerState.geminiLastError = errMsg;
        failoverNotice = `Gemini is currently experiencing high demand. Seamlessly transitioned to Groq AI.`;
        providerState.lastFailoverNotice = failoverNotice;
        console.warn(`[LLM Gateway] Gemini high demand/error (${errMsg}). Seamlessly transitioning to Groq AI...`);
      } else {
        providerState.groqFailCount++;
        providerState.groqLastFailedAt = Date.now();
        providerState.groqLastError = errMsg;
        failoverNotice = `Groq rate-limit/error. Seamlessly transitioned to Gemini AI.`;
        providerState.lastFailoverNotice = failoverNotice;
        console.warn(`[LLM Gateway] Groq error (${errMsg}). Seamlessly transitioning to Gemini AI...`);
      }
    }
  }

  // If both providers failed
  const finalError = 'Both Gemini and Groq AI models are currently experiencing high demand or unavailable. Please try again later.';
  console.error('[LLM Gateway] Both models failed:', errors.join(' | '));

  return {
    success: false,
    bothModelsFailed: true,
    provider: 'fallback',
    modelUsed: 'none',
    latencyMs: Date.now() - startTime,
    error: finalError
  };
}

/**
 * Dual-Model Text Generation with Seamless Two-Way Failover.
 */
export async function generateDualLlmText(params: {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
  maxTokens?: number;
}): Promise<LlmGatewayResponse<string>> {
  const { systemPrompt, userPrompt, timeoutMs = 6000, maxTokens = 1200 } = params;
  const startTime = Date.now();

  const now = Date.now();
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasGroqKey = Boolean(process.env.GROQ_API_KEY?.trim());

  if (!hasGeminiKey && !hasGroqKey) {
    return {
      success: false,
      bothModelsFailed: true,
      provider: 'fallback',
      modelUsed: 'none',
      latencyMs: Date.now() - startTime,
      error: 'Both Gemini and Groq AI models are not configured. Please set GEMINI_API_KEY or GROQ_API_KEY.'
    };
  }

  const isGeminiCoolingDown = (now - providerState.geminiLastFailedAt < 90000) && providerState.geminiFailCount >= 1;
  const preferGroqFirst = hasGroqKey && (!hasGeminiKey || isGeminiCoolingDown);

  const executionOrder: Array<'gemini' | 'groq'> = preferGroqFirst
    ? (hasGeminiKey ? ['groq', 'gemini'] : ['groq'])
    : (hasGroqKey ? ['gemini', 'groq'] : ['gemini']);

  const errors: string[] = [];

  for (const provider of executionOrder) {
    const attemptStart = Date.now();
    try {
      if (provider === 'gemini') {
        const gemini = getGeminiClient();
        if (!gemini) throw new Error('GEMINI_API_KEY is not configured');

        const model = 'gemini-3.8-flash';
        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Gemini timed out')), timeoutMs);
        });

        const apiPromise = gemini.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          config: {
            systemInstruction: systemPrompt,
            temperature: 0.3,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
          }
        });

        const response: any = await Promise.race([apiPromise, timeoutPromise]);
        const text = response.text || '';
        if (!text.trim()) throw new Error('Empty response from Gemini');

        providerState.geminiFailCount = 0;
        providerState.lastUsedProvider = 'gemini';
        providerState.lastSuccessModel = model;
        providerState.totalGeminiSuccess++;

        return {
          success: true,
          data: text,
          text,
          provider: 'gemini',
          modelUsed: model,
          latencyMs: Date.now() - attemptStart
        };
      } else if (provider === 'groq') {
        const messages = [
          { role: 'system' as const, content: systemPrompt },
          { role: 'user' as const, content: userPrompt }
        ];

        const { text, model } = await callGroqChat(messages, false, timeoutMs, maxTokens);
        providerState.groqFailCount = 0;
        providerState.lastUsedProvider = 'groq';
        providerState.lastSuccessModel = model;
        providerState.totalGroqSuccess++;

        return {
          success: true,
          data: text,
          text,
          provider: 'groq',
          modelUsed: model,
          latencyMs: Date.now() - attemptStart
        };
      }
    } catch (err: any) {
      errors.push(`${provider}: ${err?.message || err}`);
      if (provider === 'gemini') {
        providerState.geminiFailCount++;
        providerState.geminiLastFailedAt = Date.now();
      } else {
        providerState.groqFailCount++;
        providerState.groqLastFailedAt = Date.now();
      }
    }
  }

  return {
    success: false,
    bothModelsFailed: true,
    provider: 'fallback',
    modelUsed: 'none',
    latencyMs: Date.now() - startTime,
    error: 'Both Gemini and Groq AI models are currently experiencing high demand or unavailable. Please try again later.'
  };
}
