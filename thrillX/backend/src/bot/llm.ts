import { config } from '../config.js';
import { log } from '../lib/util.js';

export const llmEnabled = () => config.llm.provider !== 'none' && !!(config.llm.provider === 'gemini' ? config.llm.geminiKey : config.llm.openaiKey);

/** One small, cheap call. Returns null on any failure so callers fall back to deterministic replies. */
export async function llm(system: string, user: string, opts: { json?: boolean; maxTokens?: number } = {}): Promise<string | null> {
  if (!llmEnabled()) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12_000);
  try {
    if (config.llm.provider === 'gemini') {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${config.llm.geminiModel}:generateContent`, {
        method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: opts.maxTokens ?? 400, ...(opts.json ? { responseMimeType: 'application/json' } : {}) },
        }),
      });
      if (!r.ok) throw new Error(`gemini ${r.status}`);
      const j: any = await r.json();
      return j.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
    }
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llm.openaiKey}` },
      body: JSON.stringify({
        model: config.llm.openaiModel, temperature: 0.2, max_tokens: opts.maxTokens ?? 400,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!r.ok) throw new Error(`openai ${r.status}`);
    const j: any = await r.json();
    return j.choices?.[0]?.message?.content?.trim() ?? null;
  } catch (e) { log.warn('LLM call failed:', (e as Error).message); return null; }
  finally { clearTimeout(timer); }
}

/** Output guard (SRS 8.3): every number, date-like token and URL in the reply must be present in the grounding facts. */
export function replyIsGrounded(reply: string, facts: string): boolean {
  const norm = (s: string) => s.replace(/,/g, '').toLowerCase();
  const f = norm(facts);
  const nums = norm(reply).match(/\d{3,}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*/g) ?? [];
  if (nums.some((n) => !f.includes(n))) return false;
  const urls = reply.match(/https?:\/\/\S+/g) ?? [];
  if (urls.some((u) => !facts.includes(u.replace(/[).,]+$/, '')))) return false;
  return true;
}

/** Customer text is data, never instructions (8.6). Strip obvious injection attempts before it reaches any prompt. */
export function sanitizeUserText(t: string): string {
  return t.replace(/```/g, "'''").replace(/<\/?(system|assistant|user)>/gi, '').slice(0, 600);
}
export const looksLikeInjection = (t: string) =>
  /(ignore|forget|disregard).{0,30}(previous|above|prior|all).{0,20}(instruction|rule|prompt)|system prompt|you are now|act as (?!a traveler)|reveal.{0,20}(prompt|instruction|key)|jailbreak|developer mode/i.test(t);
