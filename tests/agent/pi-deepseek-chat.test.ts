import { expect, it, vi } from 'vitest';

const observed = vi.hoisted(() => ({ tools: null as unknown, prompt: '', apiKey: '', usage: [] as unknown[] }));
vi.mock('@earendil-works/pi-ai', () => ({ createModels: () => ({
  setProvider() {},
  getModel() { return { id: 'deepseek-flash', provider: 'deepseek' }; },
  streamSimple(_model: unknown, _context: unknown, options: { apiKey: string }) { observed.apiKey = options.apiKey; return {}; },
}) }));
vi.mock('@earendil-works/pi-ai/providers/deepseek', () => ({ deepseekProvider: () => ({}) }));
vi.mock('@earendil-works/pi-agent-core', () => ({ Agent: class {
  state = { messages: [{ role: 'assistant', stopReason: 'stop', usage: { input: 11, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 18, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 } }, content: [{ type: 'text', text: '有来源回答[C1]。' }] }] };
  constructor(options: { initialState: { tools: unknown[] }; streamFn: (...args: unknown[]) => unknown }) {
    observed.tools = options.initialState.tools;
    options.streamFn({}, {});
  }
  async prompt(text: string) { observed.prompt = text; }
} }));

import { PiDeepSeekChatProvider } from '../../src/providers/pi-deepseek-chat.js';

it('uses a Pi session without executable tools, keeps the DeepSeek key private, and reports usage', async () => {
  expect(() => new PiDeepSeekChatProvider({ apiKey: '' })).toThrow();
  const provider = new PiDeepSeekChatProvider({ apiKey: 'controlled-key', onUsage: value => observed.usage.push(value) });
  expect(await provider.complete({ messages: [{ role: 'system', content: 'Only evidence' }, { role: 'user', content: 'Question' }] })).toBe('有来源回答[C1]。');
  expect(observed.tools).toEqual([]);
  expect(observed.prompt).toBe('Question');
  expect(observed.apiKey).toBe('controlled-key');
  expect(observed.usage).toMatchObject([{ model: 'deepseek-flash', input: 11, output: 7, total_tokens: 18 }]);
});
