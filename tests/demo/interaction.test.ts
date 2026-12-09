// @vitest-environment jsdom
import { createElement } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { PDF_POLL_CONFIG, TURN_ANIMATION_CONFIG } from './test-demo-app.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';
import { createDemoWorkbenchServices } from '../../web/src/services/workbench-services.js';
import type { WorkbenchServices } from '../../web/src/services/memory-client.js';

const ORIGINAL_POLL = { ...PDF_POLL_CONFIG };
const ORIGINAL_ANIM = { ...TURN_ANIMATION_CONFIG };

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  };
}

function htmlResponse(status: number, html: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'text/html' }),
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
    text: async () => html,
  };
}

async function openRightPanel(user: ReturnType<typeof userEvent.setup>) {
  const existing = screen.queryByLabelText('企业记忆面板');
  if (existing) return existing;
  await user.click(screen.getByRole('button', { name: '展开记忆面板' }));
  return screen.getByLabelText('企业记忆面板');
}

async function openPanelCompany(
  user: ReturnType<typeof userEvent.setup>,
  rightPanel: HTMLElement,
  companyName: RegExp,
) {
  const toggleBtn = within(rightPanel).queryByRole('button', { name: /浏览已归档企业/ });
  if (toggleBtn && toggleBtn.getAttribute('aria-expanded') === 'false') {
    await user.click(toggleBtn);
  }
  await user.click(within(rightPanel).getByRole('button', { name: companyName }));
}

async function sendChat(user: ReturnType<typeof userEvent.setup>, text: string) {
  const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
  await user.type(input, text);
  await user.click(screen.getByRole('button', { name: '发送消息' }));
}

beforeEach(() => {
  demoMemoryClient.resetDemoState();
  Object.assign(PDF_POLL_CONFIG, ORIGINAL_POLL);
  TURN_ANIMATION_CONFIG.recallDelayMs = 0;
  TURN_ANIMATION_CONFIG.updateDelayMs = 0;
});

afterEach(() => {
  Object.assign(PDF_POLL_CONFIG, ORIGINAL_POLL);
  Object.assign(TURN_ANIMATION_CONFIG, ORIGINAL_ANIM);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Minimalist Chat-first + Focused Enterprise Memory Library V1.3 interactions', () => {
  it('passes previous user and assistant messages to each later Agent turn', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const requests: Parameters<typeof base.agent.runAgentTurn>[0][] = [];
    const services: WorkbenchServices = {
      ...base,
      agent: {
        ...base.agent,
        runAgentTurn: async (request, signal) => {
          requests.push(request);
          return base.agent.runAgentTurn(request, signal);
        },
      },
    };
    render(createElement(App, { services }));

    await sendChat(user, '旭阳新材主营业务是什么？');
    await waitFor(() => expect(within(screen.getByLabelText('对话消息记录')).getAllByRole('article')).toHaveLength(2));
    await sendChat(user, '还有哪些业务？');
    await waitFor(() => expect(requests).toHaveLength(2));

    expect(requests[1]?.conversationHistory).toHaveLength(2);
    expect(requests[1]?.conversationHistory?.[0]).toMatchObject({ role: 'user', text: '旭阳新材主营业务是什么？' });
    expect(requests[1]?.conversationHistory?.[1]).toMatchObject({ role: 'assistant' });
  });

  it('renders home screen with pinned right memory panel in clean empty state and supports manual collapse/expand', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    expect(screen.getByRole('heading', { name: '今天想研审哪家企业？' })).toBeTruthy();
    // Pinned open by default; the directory is expanded before any turn.
    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(within(rightPanel).queryByText('尚无本轮记忆动态')).toBeNull();
    expect(within(rightPanel).getByRole('button', { name: /浏览已归档企业/ }).getAttribute('aria-expanded')).toBe('true');

    // User can manually collapse the panel and re-expand it anytime
    await user.click(screen.getByRole('button', { name: '收起记忆面板' }));
    expect(screen.queryByLabelText('企业记忆面板')).toBeNull();

    const openBtn = screen.getByRole('button', { name: '展开记忆面板' });
    expect(openBtn.textContent?.trim()).toBe('企业记忆');
    await user.click(openBtn);

    const reopenedPanel = screen.getByLabelText('企业记忆面板');
    expect(within(reopenedPanel).getByRole('button', { name: /旭阳新材/ })).toBeTruthy();
    expect(within(reopenedPanel).getByRole('button', { name: /清禾精密材料/ })).toBeTruthy();
    expect(within(reopenedPanel).getByRole('button', { name: /星澜光电装备/ })).toBeTruthy();
  });

  it('shows company card load failures instead of presenting an empty company directory', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const { getInitialSnapshot: initialSnapshot, ...asyncBase } = base;
    void initialSnapshot;
    const services: WorkbenchServices = {
      ...asyncBase,
      query: {
        ...base.query,
        listCompanyCardSummaries: async () => ({
          status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: '企业画像服务暂不可用', retryable: true },
        }),
      },
    };
    render(createElement(App, { services }));
    await user.click(await screen.findByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    expect((await within(library).findByRole('alert')).textContent).toContain('企业卡片加载失败：企业画像服务暂不可用');
    expect(within(library).queryByText('未找到匹配企业')).toBeNull();
  });

  it('shows detail read failure outside the drawer and clears the unverified record', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const services: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getMemoryRecord: async () => ({
          status: 'ERROR', error: { code: 'SOURCE_UNAVAILABLE', message: '权威记忆文件无法读取', retryable: false },
        }),
      },
    };
    render(createElement(App, { services }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('button', { name: /展开底层正式记忆档案/ }));
    await user.click(await within(library).findByRole('button', { name: /主营业务.*改性复合新材与树脂基材/ }));
    expect(await screen.findByText('记忆详情读取失败：权威记忆文件无法读取')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(library).queryByText('改性工程复合材料为核心')).toBeNull();
  });

  it('opens Enterprise Memory Library as a 6-company card wall, drills into detail with inline synthesis (no separate tab), and returns back', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));

    const library = screen.getByLabelText('企业记忆库工作台');
    const wall = within(library).getByLabelText('企业卡片墙');
    expect(within(wall).getAllByRole('button')).toHaveLength(6);
    // M-07: Company card wall clearly marks 6th-category synthesis with citation count (streamlined label + disclaimer tooltip)
    expect(within(wall).getAllByText('综合观察').length).toBe(6);

    // Filter alerts only
    await user.click(within(library).getByRole('button', { name: /仅看异常/ }));
    expect(within(wall).queryByRole('button', { name: /泽瑞生物/ })).toBeNull();
    await user.click(within(library).getByRole('button', { name: /全部企业/ }));

    // Search and click 星澜光电装备 card to enter detail page
    await user.type(within(library).getByLabelText('搜索企业库'), '星澜');
    await user.click(within(wall).getByRole('button', { name: /星澜光电装备/ }));

    expect(await within(library).findByRole('heading', { name: '星澜光电装备', level: 1 })).toBeTruthy();
    // 6th-category synthesis is inline under company name, NOT a standalone tab
    expect(within(library).queryByRole('tab', { name: '综合观察' })).toBeNull();
    const inlineSynth = within(library).getByLabelText('第六类综合观察');
    expect(within(inlineSynth).getByText('综合观察')).toBeTruthy();
    expect(inlineSynth.textContent).toContain('2025 年研发费用 5,420 万');
    expect(inlineSynth.textContent).toContain('存在未闭环风险');

    // Expand inline synthesis provenance disclosure (crisp UI copy while preserving V1.3 disclaimer tooltip)
    const synthTag = within(inlineSynth).getByText('综合观察').closest('.inline-synth-tag');
    expect(synthTag?.getAttribute('title')).toContain('非正式长期记忆');
    expect(synthTag?.getAttribute('title')).toContain('不写入正式记忆库');
    await user.click(within(inlineSynth).getByRole('button', { name: /引用依据/ }));
    expect(within(inlineSynth).getByText(/基于以下引用记忆实时汇总生成/)).toBeTruthy();

    expect(within(library).getAllByText(/新签 1\.15 亿元半导体封测视觉检测设备框架订单/).length).toBeGreaterThanOrEqual(1);

    // Expand underlying formal archive & collapsible information gaps
    await user.click(within(library).getByRole('button', { name: /展开底层正式记忆档案/ }));
    await user.click(within(library).getByRole('button', { name: /信息缺口/ }));
    expect(within(library).getAllByText(/P0 ·/).length).toBeGreaterThan(0);

    // Return to card wall via 全部企业
    await user.click(within(library).getByRole('button', { name: '全部企业' }));
    expect(within(library).getByLabelText('企业卡片墙')).toBeTruthy();
  });

  it('handles a single conversation turn involving MULTIPLE companies and auto-opens right panel with switcher pills', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '对比旭阳新材和清禾精密材料的毛利率与风险');

    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/【旭阳新材】/)).toBeTruthy();
    expect(within(thread).getByText(/【清禾精密材料】/)).toBeTruthy();

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const switcher = await within(rightPanel).findByLabelText('本会话涉及企业快捷切换');
    expect(within(switcher).getByRole('button', { name: '旭阳新材' })).toBeTruthy();
    expect(within(switcher).getByRole('button', { name: '清禾精密材料' })).toBeTruthy();

    await user.click(within(switcher).getByRole('button', { name: '清禾精密材料' }));
    expect(
      ((await within(rightPanel).findByLabelText('记忆面板切换企业')) as HTMLSelectElement).value,
    ).toBe('COMP-QINGHE');
  });

  it('dynamically reveals concrete recalled memories during generation, collapsible -/+ diff without approval button, and collapses earlier turns', async () => {
    const user = userEvent.setup();
    TURN_ANIMATION_CONFIG.recallDelayMs = 120;
    TURN_ANIMATION_CONFIG.updateDelayMs = 120;
    render(createElement(App));

    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');

    // Stage 1: Chat thinking & right panel immediately surfaces concrete recalled memory
    expect(await screen.findByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = within(rightPanel).getByLabelText('实时记忆动态');
    expect(within(liveCard).getByText('召回记忆中')).toBeTruthy();
    expect(within(liveCard).getByText('正在召回相关长期记忆')).toBeTruthy();
    expect(within(liveCard).getByText(/主营改性复合新材与树脂基材/)).toBeTruthy();

    // Stage 3: Post-turn compact summary hides approval button by design; expanding reveals full -/+ diff
    expect(await within(liveCard).findByText('已更新')).toBeTruthy();
    expect(within(liveCard).getByLabelText('本轮新增提取')).toBeTruthy();
    expect(within(liveCard).getByText(/2026Q1 新增两家华东新能源主机厂复合结构件定点/)).toBeTruthy();
    expect(within(liveCard).queryByRole('button', { name: '确认核实' })).toBeNull();

    await user.click(within(liveCard).getByRole('button', { name: '展开对照' }));
    expect(within(liveCard).getByLabelText('原印象')).toBeTruthy();

    // Turn 2 collapses Turn 1 into a 1-line summary row
    TURN_ANIMATION_CONFIG.recallDelayMs = 0;
    TURN_ANIMATION_CONFIG.updateDelayMs = 0;
    await sendChat(user, '对比旭阳新材和清禾精密材料的毛利率与风险');
    expect(await within(rightPanel).findByRole('button', { name: /第 1 轮.*更新 主营业务/ })).toBeTruthy();
  });

  it('auto-captures new research info into an immutable pending version with inline diff in right panel', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');

    const thread = screen.getByLabelText('对话消息记录');
    expect(await within(thread).findByText(/已自动更新「旭阳新材」的长期记忆/)).toBeTruthy();

    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(within(rightPanel).getByText(/更新演进 · 事实演进/)).toBeTruthy();
    expect(within(rightPanel).getByText(/MEM-001 v2→v3/)).toBeTruthy();
  });

  it('single-flights synthesis and ignores a response after the selected historical context changes', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let explicitCalls = 0;
    let resolveSynthesis: (result: Awaited<ReturnType<typeof base.query.getCompanySynthesis>>) => void = () => {
      throw new Error('Synthesis request has not started');
    };
    const services: WorkbenchServices = {
      ...base,
      readOnlyResearch: true,
      query: {
        ...base.query,
        getCompanySynthesis: async (_companyId, _asOf, queryText) => {
          if (!queryText) return { status: 'NO_MATCH' };
          explicitCalls += 1;
          return await new Promise<Awaited<ReturnType<typeof base.query.getCompanySynthesis>>>((resolve) => {
            resolveSynthesis = resolve;
          });
        },
      },
    };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(createElement(App, { services }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    const generate = await within(library).findByRole('button', { name: '按需生成综合观察' });
    await user.click(generate);
    const pending = await within(library).findByRole('button', { name: '生成中…' });
    expect(pending.hasAttribute('disabled')).toBe(true);
    await user.click(pending);
    expect(explicitCalls).toBe(1);

    await user.selectOptions(within(library).getByLabelText('记忆库历史时间点'), '2026-04-14T15:30:00.000Z');
    expect(await within(library).findByText(/历史快照回放中/)).toBeTruthy();
    const staleSynthesis = demoMemoryClient.getCompanySynthesis('COMP-XUYANG', null);
    if (!staleSynthesis) throw new Error('Expected a synthesis fixture result');
    resolveSynthesis({ status: 'OK', data: staleSynthesis });
    await waitFor(() => expect(within(library).queryByText(staleSynthesis.card_stance)).toBeNull());
  });

  it('switches right panel to 星澜光电装备 with inline 6th-category synthesis inside 印象 (no standalone 综合 tab)', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '请生成星澜光电装备的综合观察研判');

    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText('综合观察')).toBeTruthy();

    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(
      ((await within(rightPanel).findByLabelText('记忆面板切换企业')) as HTMLSelectElement).value,
    ).toBe('COMP-XINGLAN');
    expect(within(rightPanel).queryByRole('tab', { name: '综合' })).toBeNull();
    expect(within(rightPanel).getByText('综合观察')).toBeTruthy();
  });

  it('supports manual immutable editing in MemoryDetailDrawer and preserves v1 historical evidence', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.click(await within(rightPanel).findByRole('button', { name: /主营业务.*改性复合新材与树脂基材/ }));

    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /v1 · 历史/ }));
    expect(
      within(dialog).getByText(
        /公司以改性工程复合材料为核心，向客户提供定制配方服务，应用于汽车零部件和 3C 电子等场景。/,
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /2025 年度报告/ })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: /v2 · 当前/ }));
    await user.click(within(dialog).getByRole('button', { name: '修订 / 核验' }));
    const bodyInput = within(dialog).getByLabelText('编辑记忆正文') as HTMLTextAreaElement;
    await user.clear(bodyInput);
    await user.type(bodyInput, '人工审阅修订后的旭阳新材主营业务描述[[S1]');
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));

    expect(await within(dialog).findByText('v3 · 当前最新')).toBeTruthy();
    expect(within(dialog).getByText(/人工审阅修订后的旭阳新材主营业务描述/)).toBeTruthy();
  });

  it('switches global as_of historical cutoff and replays historical memory states in focused library', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    expect(await within(library).findByRole('heading', { name: '旭阳新材', level: 1 })).toBeTruthy();
    expect(within(library).queryByText(/传闻拟.*收购华南特种树脂厂/)).toBeNull();

    await user.selectOptions(within(library).getByLabelText('记忆库历史时间点'), '2026-03-20T23:59:59.000Z');
    expect(await within(library).findByText(/历史快照回放中/)).toBeTruthy();
    expect((await within(library).findAllByText(/市场传闻拟.*收购华南特种树脂厂/)).length).toBeGreaterThanOrEqual(1);
    await user.click(within(library).getByRole('button', { name: /展开底层正式记忆档案/ }));
    expect((await within(library).findAllByText(/市场传闻拟.*收购华南特种树脂厂/)).length).toBeGreaterThanOrEqual(2);
  });

  it('downloads actual Markdown bytes with version, source anchors, gaps and synthetic labels', async () => {
    const user = userEvent.setup();
    let downloaded: NodeBlob | undefined;
    let filename = '';
    vi.stubGlobal('Blob', NodeBlob);
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((blob: NodeBlob) => {
        downloaded = blob;
        return 'blob:demo-profile';
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const wall = screen.getByLabelText('企业卡片墙');
    await user.click(within(wall).getByRole('button', { name: /旭阳新材/ }));
    await user.click(screen.getByRole('button', { name: '导出画像' }));
    expect(filename).toBe('旭阳新材-演示企业画像.md');
    const text = await downloaded!.text();
    expect(text).toContain('虚构案例');
    expect(text).toContain('MEM-001 / v2');
    expect(text).toContain('来源锚点：A03');
    expect(text).toContain('【虚构材料】');
    expect(text).toContain('暂无足够资料');
    expect(screen.getByRole('status').textContent).toContain('已导出');
  });

  // ============================================================================
  // Integrated PDF Upload UI tests (from origin/feature/pdf-upload-ui)
  // ============================================================================

  it('reuses existing dataset Markdown immediately when an already-indexed PDF is uploaded', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        status: 'reused',
        cache_hit: true,
        company_id: 'C003',
        source_pdf_name: 'C003_doc_003_二元酸项目投产公告.pdf',
        markdown_rel_path: 'data/Enterprise_Dataset/C003/parsed_chunked/C003_doc_003_二元酸项目投产公告_flash/combined.md',
        pages: 1,
        tier: 'flash',
        ocr_mode: 'txt',
        markdown: '# 二元酸项目投产公告\n\n项目已进入试生产阶段。',
        message: '命中已有数据集，直接复用已有 Markdown，无需重复解析。',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    const pdf = new File(['%PDF-1.4 sample'], 'C003_doc_003_二元酸项目投产公告.pdf', { type: 'application/pdf' });
    await user.upload(input, pdf);
    expect(fetchMock).toHaveBeenCalledWith('/api/pdf/upload', expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByText(/已解析完成/)).toBeTruthy();
    expect(screen.getByText(/项目已进入试生产阶段/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('文档解析完成');
  });

  it('polls a 202 background job through processing to completed and fetches decoupled Markdown via /api/pdf/markdown', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.initialMs = 10;
    PDF_POLL_CONFIG.intervalMs = 10;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_ok_1', message: '已加入队列' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'processing', message: '正在分块解析...' }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          status: 'completed',
          message: '解析完成',
          result: {
            cache_hit: false,
            company_id: 'newdoc_abc123',
            source_pdf_name: 'newdoc_abc123.pdf',
            markdown_rel_path: 'data/Uploaded_Documents/newdoc_abc123/parsed_chunked/newdoc_flash/combined.md',
            pages: 3,
            tier: 'flash',
            ocr_mode: 'txt',
            markdown_bytes: 42,
            message: '已完成自动解析并保存至数据集。',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          markdown_rel_path: 'data/Uploaded_Documents/newdoc_abc123/parsed_chunked/newdoc_flash/combined.md',
          markdown: '# 新文档标题\n\n后台解析正文内容。',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 novel'], 'newdoc.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/已解析完成/)).toBeTruthy();
    expect(screen.getByText(/后台解析正文内容/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3]?.[0]).toContain('/api/pdf/markdown?path=');
  });

  it('attaches optional company_id to FormData only when a company is selected', async () => {
    const user = userEvent.setup();
    const sentCompanyIds: Array<FormDataEntryValue | null> = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const form = init?.body as FormData;
      sentCompanyIds.push(form.get('company_id'));
      return Promise.resolve(
        jsonResponse(200, {
          status: 'reused',
          cache_hit: true,
          company_id: form.get('company_id') || 'unassigned',
          source_pdf_name: 'doc.pdf',
          pages: 1,
          tier: 'flash',
          ocr_mode: 'txt',
          markdown: '# OK',
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;

    await user.upload(input, new File(['%PDF-1.4 default'], 'a.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(sentCompanyIds.length).toBe(1));
    expect(sentCompanyIds[0]).toBeNull();

    await user.selectOptions(screen.getByLabelText('PDF 归属企业'), 'C003');
    await user.upload(input, new File(['%PDF-1.4 c003'], 'b.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(sentCompanyIds.length).toBe(2));
    expect(sentCompanyIds[1]).toBe('C003');
  });

  it('handles HTTP 400, JSON/HTML 413, JSON/HTML 429, and non-JSON 502 proxy errors gracefully', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(400, { detail: '缺少 %PDF- 文件头。' }))
      .mockResolvedValueOnce(jsonResponse(413, {}))
      .mockResolvedValueOnce(htmlResponse(413, '<html><body>413 Request Entity Too Large</body></html>'))
      .mockResolvedValueOnce(jsonResponse(429, { detail: '后台解析队列已满（上限 10）。' }))
      .mockResolvedValueOnce(htmlResponse(429, '<html><body>429 Too Many Requests</body></html>'))
      .mockResolvedValueOnce(htmlResponse(502, '<html><body>502 Bad Gateway</body></html>'));
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;

    await user.upload(input, new File(['bad'], 'bad.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/缺少 %PDF- 文件头/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'huge1.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 413/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'huge2.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 413/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'busy1.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/后台解析队列已满/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'busy2.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 429/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'proxy.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 502/)).toBeTruthy();
  });

  it('stops polling on missing job_id, expired 404, failed job, unknown status, or poll timeout', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.initialMs = 5;
    PDF_POLL_CONFIG.intervalMs = 5;
    PDF_POLL_CONFIG.maxWaitMs = 30;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_404' }))
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_fail' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'failed', message: 'MinerU 解析异常' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_unknown' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'weird_state' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_slow' }))
      .mockResolvedValue(jsonResponse(200, { status: 'processing', message: '仍在处理' }));
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;

    await user.upload(input, new File(['%PDF-1.4 m'], 'm.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/任务编号缺失/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 e'], 'e.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 404/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 a'], 'a.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/MinerU 解析异常/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 b'], 'b.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/未知的后台任务状态/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 c'], 'c.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/轮询超时/)).toBeTruthy();
  });

  it('aborts hung POST upload and hung GET poll request on per-request timeout and applies polling backoff', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.uploadTimeoutMs = 25;
    PDF_POLL_CONFIG.pollRequestTimeoutMs = 25;
    PDF_POLL_CONFIG.initialMs = 10;
    PDF_POLL_CONFIG.intervalMs = 20;
    PDF_POLL_CONFIG.maxIntervalMs = 50;

    const hungFetch = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });

    const fetchMock1 = vi.fn(hungFetch);
    vi.stubGlobal('fetch', fetchMock1);
    render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 hung'], 'hung.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/上传 PDF 请求超时/)).toBeTruthy();

    const fetchMock2 = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_hung' }))
      .mockImplementationOnce(hungFetch);
    vi.stubGlobal('fetch', fetchMock2);
    await user.upload(input, new File(['%PDF-1.4 hung2'], 'hung2.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/单次请求超时/)).toBeTruthy();

    PDF_POLL_CONFIG.uploadTimeoutMs = 5000;
    PDF_POLL_CONFIG.pollRequestTimeoutMs = 5000;
    const pollDelays: number[] = [];
    const origSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((cb: TimerHandler, delay?: number) => {
      if (typeof delay === 'number' && delay >= 10 && delay <= 50) {
        pollDelays.push(delay);
        return origSetTimeout(cb, 2);
      }
      return origSetTimeout(cb, delay);
    }) as typeof window.setTimeout);

    const fetchMock3 = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_backoff' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'queued' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'failed', message: 'stopped' }));
    vi.stubGlobal('fetch', fetchMock3);
    await user.upload(input, new File(['%PDF-1.4 bo'], 'bo.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/stopped/)).toBeTruthy();
    expect(pollDelays).toEqual([10, 20, 25, 31]);
  });

  it('disables input during upload and aborts in-flight fetch on unmount', async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise(() => undefined);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 hold'], 'hold.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(input.disabled).toBe(true));
    expect(capturedSignal?.aborted).toBe(false);
    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('enforces timeout and unmount abort even when response headers arrive but body res.json() stalls on /api/pdf/markdown', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.initialMs = 5;
    PDF_POLL_CONFIG.intervalMs = 5;
    PDF_POLL_CONFIG.markdownTimeoutMs = 25;

    let mdSignal: AbortSignal | undefined;
    const stalledBodyResponse = () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () => new Promise<unknown>(() => undefined),
    });

    const fetchMock1 = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/pdf/upload')) {
        return Promise.resolve(jsonResponse(202, { status: 'processing', job_id: 'job_md_stall' }));
      }
      if (url.startsWith('/api/pdf/jobs/')) {
        return Promise.resolve(
          jsonResponse(200, {
            status: 'completed',
            result: {
              company_id: 'C001',
              source_pdf_name: 'a.pdf',
              markdown_rel_path: 'data/Enterprise_Dataset/C001/parsed_chunked/a/combined.md',
              pages: 1,
              tier: 'flash',
              ocr_mode: 'txt',
            },
          }),
        );
      }
      mdSignal = init?.signal ?? undefined;
      return Promise.resolve(stalledBodyResponse());
    });
    vi.stubGlobal('fetch', fetchMock1);
    const { unmount } = render(createElement(App));
    await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 mds'], 'mds.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/单次请求超时/)).toBeTruthy();
    expect(mdSignal?.aborted).toBe(true);
    unmount();

    PDF_POLL_CONFIG.markdownTimeoutMs = 30_000;
    let unmountMdSignal: AbortSignal | undefined;
    const fetchMock2 = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/pdf/upload')) {
        return Promise.resolve(jsonResponse(202, { status: 'processing', job_id: 'job_md_unmount' }));
      }
      if (url.startsWith('/api/pdf/jobs/')) {
        return Promise.resolve(
          jsonResponse(200, {
            status: 'completed',
            result: {
              company_id: 'C001',
              source_pdf_name: 'b.pdf',
              markdown_rel_path: 'data/Enterprise_Dataset/C001/parsed_chunked/b/combined.md',
              pages: 1,
              tier: 'flash',
              ocr_mode: 'txt',
            },
          }),
        );
      }
      unmountMdSignal = init?.signal ?? undefined;
      return Promise.resolve(stalledBodyResponse());
    });
    vi.stubGlobal('fetch', fetchMock2);
    const view2 = render(createElement(App));
    await openRightPanel(user);
    const input2 = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input2, new File(['%PDF-1.4 mdu'], 'mdu.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(unmountMdSignal).toBeDefined());
    expect(unmountMdSignal?.aborted).toBe(false);
    view2.unmount();
    expect(unmountMdSignal?.aborted).toBe(true);
  });

  // ============================================================================
  // PR #17 Round-1 Rectification Regression Tests (M-01..M-07, N-01..N-06)
  // ============================================================================

  it('highlights invalidated rumor status (INVALIDATE) in chat instead of stateless RAG fallback', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？');

    const thread = screen.getByLabelText('对话消息记录');
    expect(await within(thread).findByText(/\[已失效\]/)).toBeTruthy();
    expect(within(thread).getByText(/该传闻已标记为失效/)).toBeTruthy();
  });

  it('completes Turn 1 inline diff cleanly even when Turn 2 is sent while Turn 1 is still in updating stage (M-01)', async () => {
    const user = userEvent.setup();
    TURN_ANIMATION_CONFIG.recallDelayMs = 60;
    TURN_ANIMATION_CONFIG.updateDelayMs = 180;
    render(createElement(App));

    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');

    // Wait until Turn 1 reaches Stage 2 ('updating': assistant reply visible, Stage 3 diff timer still pending)
    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(await within(rightPanel).findByText('评估更新中')).toBeTruthy();

    // Immediately send Turn 2 while Turn 1 is still in 'updating'
    await sendChat(user, '对比旭阳新材和清禾精密材料的毛利率与风险');

    // Wait for BOTH turns to complete independently
    await waitFor(
      () => {
        expect(within(rightPanel).queryByText('评估更新中')).toBeNull();
        expect(within(rightPanel).queryByText('召回记忆中')).toBeNull();
      },
      { timeout: 1500 },
    );

    // Turn 1 collapsed row must show completed UPDATE (not stuck in updating!) and expand to reveal full diff
    const turn1Row = within(rightPanel).getByRole('button', { name: /第 1 轮.*更新 主营业务/ });
    await user.click(turn1Row);
    const turn1Card = within(rightPanel).getByLabelText('第 1 轮记忆动态');
    expect(within(turn1Card).getByText('已更新')).toBeTruthy();
    expect(within(turn1Card).getByText(/MEM-001 v2→v3/)).toBeTruthy();

    // Turn 2 is latest expanded card with distinct monotonic turn number
    const turn2Card = within(rightPanel).getByLabelText('实时记忆动态');
    expect(within(turn2Card).getByText('第 2 轮')).toBeTruthy();
    expect(within(turn2Card).getByText('本轮无更新')).toBeTruthy();

    // Both user+assistant message pairs exist in chat thread (4 messages total)
    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/已自动更新「旭阳新材」的长期记忆/)).toBeTruthy();
    expect(within(thread).getByText(/【清禾精密材料】/)).toBeTruthy();
  });

  it('renders FLAG_DISPUTE and INVALIDATE accurately in TurnMemoryTraceCard via injected WorkbenchServices (M-02, M-03)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let callCount = 0;

    const customServices: WorkbenchServices = {
      ...base,
      agent: {
        ...base.agent,
        runAgentTurn: async (req) => {
          callCount += 1;
          if (callCount === 1) {
            return {
              status: 'OK',
              data: {
                user_message: { id: 'u-disp', role: 'user', timestamp: '10:00', text: req.text },
                assistant_message: {
                  id: 'a-disp',
                  role: 'assistant',
                  timestamp: '10:00',
                  answer_kind: 'memory_capture',
                  text: '检测到客户集中度口径冲突，已标记争议。',
                  auto_captures: [
                    {
                      memory_id: 'MEM-008',
                      company_id: 'COMP-XUYANG',
                      company_name: '旭阳新材',
                      topic_key: 'concentration_dependence',
                      title: '前五大客户集中度口径存在争议',
                      action: 'FLAG_DISPUTE',
                      subtype: 'conflict',
                      from_version: 1,
                      to_version: 2,
                      verification_status: 'disputed',
                      event_id: 'EVT-005',
                      summary: '触发 FLAG_DISPUTE',
                      before_impression: '前五大客户占比 58.4%',
                      after_impression: '前五大口径存在同一控制争议',
                      extracted_delta: '穿透核查疑似同一集团超 32%',
                      before_verification: 'verified',
                      after_verification: 'disputed',
                      dispute_sides: [
                        { label: '公司年报口径', stance: '前五大 58.4%，无单一超 30%', anchors: ['A06'] },
                        { label: '人工穿透记录', stance: '合并占比可能超 32%', anchors: ['R01'] },
                      ],
                    },
                  ],
                },
                detected_company_ids: ['COMP-XUYANG'],
                focus_company_id: 'COMP-XUYANG',
                suggested_panel_tab: 'activity',
                highlighted_memory_ids: ['MEM-008'],
                latest_event_id: 'EVT-005',
              },
            };
          }
          if (callCount === 2) {
            return {
              status: 'OK',
              data: {
                user_message: { id: 'u-inv', role: 'user', timestamp: '10:01', text: req.text },
                assistant_message: {
                  id: 'a-inv',
                  role: 'assistant',
                  timestamp: '10:01',
                  answer_kind: 'memory_capture',
                  text: '并购传闻已澄清证伪并标记失效。',
                  auto_captures: [
                    {
                      memory_id: 'MEM-013',
                      company_id: 'COMP-XUYANG',
                      company_name: '旭阳新材',
                      topic_key: 'major_restructuring',
                      title: '并购传闻已证伪',
                      action: 'INVALIDATE',
                      subtype: 'invalid',
                      from_version: 1,
                      to_version: 2,
                      verification_status: 'verified',
                      event_id: 'EVT-004',
                      summary: '已证伪失效',
                      before_impression: '传闻拟收购特种树脂厂',
                      after_impression: '传闻已澄清否认并失效',
                      extracted_delta: '公司正式澄清公告否认收购传闻',
                      before_verification: 'unverified',
                      after_verification: 'verified',
                      invalidation_reason: '公司 2026-04-02 正式澄清公告明确否认收购意向。',
                    },
                  ],
                },
                detected_company_ids: ['COMP-XUYANG'],
                focus_company_id: 'COMP-XUYANG',
                suggested_panel_tab: 'activity',
                highlighted_memory_ids: ['MEM-013'],
                latest_event_id: 'EVT-004',
              },
            };
          }
          // Call 3: retrieval error must NEVER fall through into memory_gap
          return {
            status: 'ERROR',
            error: {
              code: 'MODEL_UNAVAILABLE',
              message: '本地向量模型服务暂不可用（MODEL_UNAVAILABLE）',
              retryable: true,
            },
          };
        },
      },
    };

    render(createElement(App, { services: customServices }));

    // 1. FLAG_DISPUTE turn
    await sendChat(user, '补充客户穿透核查冲突');
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard1 = await within(rightPanel).findByLabelText('实时记忆动态');
    expect(within(liveCard1).getByText('标记争议')).toBeTruthy();
    expect(within(liveCard1).getByText('公司年报口径')).toBeTruthy();
    expect(within(liveCard1).getByText('人工穿透记录')).toBeTruthy();
    expect(within(liveCard1).queryByRole('button', { name: '确认核实' })).toBeNull();

    // 2. INVALIDATE turn
    await sendChat(user, '澄清公告否认并购传闻');
    const liveCard2 = await within(rightPanel).findByLabelText('实时记忆动态');
    expect(within(liveCard2).getByText('标记失效')).toBeTruthy();
    expect(within(liveCard2).getByText(/历史版本 v1 已完整保留可回溯/)).toBeTruthy();
    expect(within(liveCard2).queryByRole('button', { name: '修订' })).toBeNull();
    // Collapsed Turn 1 summary shows 标记争议 instead of 更新
    expect(within(rightPanel).getByRole('button', { name: /第 1 轮.*标记争议 集中度与依赖/ })).toBeTruthy();

    // 3. Retrieval ERROR turn must NOT show 长期记忆缺口
    await sendChat(user, '查询现金流');
    const thread = screen.getByLabelText('对话消息记录');
    expect(await within(thread).findByText(/检索服务异常（未归类为记忆缺口）/)).toBeTruthy();
    expect(within(thread).queryByText('长期记忆缺口')).toBeNull();
  });

  it('rejects [S01] / frontmatter in MemoryDetailDrawer, blocks editing invalidated memories, and displays synthetic source labels (N-01, N-02, M-06)', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.click(await within(rightPanel).findByRole('button', { name: /主营业务.*改性复合新材与树脂基材/ }));

    const dialog = await screen.findByRole('dialog');
    // M-06 & N-01: Version publish time label, effective interval, and 【虚构材料】 prefix
    expect(within(dialog).getByText('版本发布时间')).toBeTruthy();
    expect(within(dialog).getByText('生效时间区间')).toBeTruthy();
    expect(within(dialog).getByText('2025-01-01 起生效')).toBeTruthy();
    expect(await within(dialog).findByText(/【虚构材料】2025 年度报告/)).toBeTruthy();

    // N-02: Reject [S01] leading zero and YAML frontmatter (escape '[' as '[[' for userEvent.type)
    await user.click(within(dialog).getByRole('button', { name: '修订 / 核验' }));
    const bodyInput = within(dialog).getByLabelText('编辑记忆正文') as HTMLTextAreaElement;
    await user.clear(bodyInput);
    await user.type(bodyInput, '非法前导零引用[[S01]');
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));
    expect(within(dialog).getByRole('alert').textContent).toContain('无前导零');

    await user.clear(bodyInput);
    await user.type(bodyInput, '---\ntitle: bad\n---\n正文[[S1]');
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));
    expect(within(dialog).getByRole('alert').textContent).toContain('不能以“---”开头');
    await user.click(within(dialog).getByRole('button', { name: '关闭记忆详情' }));

    // M-04: Invalidated memory (MEM-013) hides edit button and displays read-only archive note
    await sendChat(user, '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？');
    const thread = screen.getByLabelText('对话消息记录');
    await user.click(within(thread).getByRole('button', { name: /重大资产重组 · MEM-013/ }));
    const invDialog = await screen.findByRole('dialog');
    expect(within(invDialog).getByText(/已标记失效.*不可直接修订/)).toBeTruthy();
    expect(within(invDialog).queryByRole('button', { name: '修订 / 核验' })).toBeNull();
  });

  it('fetches /api/pdf/markdown when cache_hit omits inline markdown and supports user cancel during upload (N-03)', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          status: 'reused',
          cache_hit: true,
          company_id: 'C003',
          source_pdf_name: 'cached_no_body.pdf',
          markdown_rel_path: 'data/Enterprise_Dataset/C003/parsed_chunked/cached_no_body/combined.md',
          pages: 2,
          tier: 'flash',
          ocr_mode: 'txt',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          markdown_rel_path: 'data/Enterprise_Dataset/C003/parsed_chunked/cached_no_body/combined.md',
          markdown: '# 缓存回退拉取的 Markdown 正文',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    const rightPanel = await openRightPanel(user);
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 cached'], 'cached_no_body.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/缓存回退拉取的 Markdown 正文/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toContain('/api/pdf/markdown?path=');

    // User-initiated cancel aborts in-flight upload
    let activeSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        activeSignal = init?.signal ?? undefined;
        return new Promise(() => undefined);
      }),
    );
    await user.upload(input, new File(['%PDF-1.4 cancelme'], 'cancelme.pdf', { type: 'application/pdf' }));
    const cancelBtn = await within(rightPanel).findByRole('button', { name: '取消上传' });
    await user.click(cancelBtn);
    expect(activeSignal?.aborted).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('已取消当前 PDF 上传与解析');
  });

  it('sets inert/aria-hidden on hidden mobile sidebar and manages focus on open/close (N-04)', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('max-width: 860px'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    render(createElement(App));

    const sidebar = document.querySelector('aside.left-sidebar') as HTMLElement;
    expect(sidebar.getAttribute('aria-hidden')).toBe('true');
    expect(sidebar.hasAttribute('inert')).toBe(true);

    const openMenuBtn = screen.getByRole('button', { name: '打开导航菜单' });
    await user.click(openMenuBtn);
    expect(sidebar.getAttribute('aria-hidden')).toBeNull();
    expect(sidebar.hasAttribute('inert')).toBe(false);
    const closeMenuBtn = screen.getByRole('button', { name: '关闭导航菜单' });
    expect(document.activeElement).toBe(closeMenuBtn);

    // N-10: Tab / Shift+Tab wraps focus strictly within the open mobile drawer
    const focusables = Array.from(
      sidebar.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
      ),
    );
    const lastFocusable = focusables[focusables.length - 1]!;
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(document.activeElement).toBe(lastFocusable);
    await user.keyboard('{Tab}');
    expect(document.activeElement).toBe(closeMenuBtn);

    await user.click(closeMenuBtn);
    expect(sidebar.getAttribute('aria-hidden')).toBe('true');
    expect(sidebar.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(openMenuBtn);
  });

  // ============================================================================
  // PR #17 Round-2 Rectification Regression Tests (Blocker-01, Major-03..05)
  // ============================================================================

  it('immediately clears stale latest-cutoff data while async historical as_of bundle is loading (Blocker-01)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const historicalResolvers: Array<() => void> = [];
    const delayedServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanyProfile: async (companyId, asOf, signal) => {
          if (companyId === 'COMP-XUYANG' && asOf === '2025-10-01T23:59:59.000Z') {
            await new Promise<void>((resolve) => {
              historicalResolvers.push(resolve);
            });
          }
          return base.query.getCompanyProfile(companyId, asOf, signal);
        },
      },
    };

    render(createElement(App, { services: delayedServices }));
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    expect((await within(rightPanel).findAllByText(/年报问询应收账龄上升/)).length).toBeGreaterThanOrEqual(1);

    // Switch to historical 2025-10-01 while request is still in-flight
    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '2025-10-01T23:59:59.000Z');

    // Stale 2026 inquiry data MUST disappear immediately and loading state MUST render
    expect(within(rightPanel).queryByText(/年报问询应收账龄上升/)).toBeNull();
    expect(within(rightPanel).getByText(/正在加载历史时点快照（截至 2025-10-01）/)).toBeTruthy();

    // Release historical promise -> 2025-10-01 snapshot appears without 2026 facts
    expect(historicalResolvers).toHaveLength(1);
    for (const resolve of historicalResolvers) resolve();
    expect(await within(rightPanel).findByText(/历史快照回放（截至 2025-10-01）/)).toBeTruthy();
    expect(within(rightPanel).queryByText(/年报问询应收账龄上升/)).toBeNull();
  });

  it('guards async memory detail lookups against out-of-order responses and prevents rejected runAgentTurn from locking input (Major-04, Major-05)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let resolveSlowA: (() => void) | null = null;
    let shouldRejectTurn = false;

    const resilientServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getMemoryRecord: async (companyId, memoryId, asOf, signal) => {
          if (memoryId === 'MEM-008') {
            await new Promise<void>((resolve) => {
              resolveSlowA = resolve;
            });
          }
          return base.query.getMemoryRecord(companyId, memoryId, asOf, signal);
        },
      },
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          if (shouldRejectTurn) {
            throw new Error('Network Error');
          }
          return base.agent.runAgentTurn(req, signal);
        },
      },
    };

    render(createElement(App, { services: resilientServices }));

    // 1. Out-of-order memory detail open: click slow MEM-008 then fast MEM-007
    await sendChat(user, '对比旭阳新材的营收与客户集中度');
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = await within(rightPanel).findByLabelText('实时记忆动态');

    await user.click(within(liveCard).getByRole('button', { name: /集中度与依赖/ }));
    await user.click(within(liveCard).getByRole('button', { name: /营收表现/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /2025 年度营收 6\.42 亿元/ })).toBeTruthy();

    // Now slow MEM-008 finishes AFTER MEM-007 -> MUST NOT overwrite active dialog!
    resolveSlowA!();
    await new Promise((r) => setTimeout(r, 20));
    expect(within(screen.getByRole('dialog')).getByRole('heading', { name: /2025 年度营收 6\.42 亿元/ })).toBeTruthy();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '关闭记忆详情' }));

    // 2. Rejected Promise in runAgentTurn (even with animations enabled) MUST unlock composer cleanly
    TURN_ANIMATION_CONFIG.recallDelayMs = 120;
    TURN_ANIMATION_CONFIG.updateDelayMs = 120;
    shouldRejectTurn = true;
    await sendChat(user, '测试网络断开异常');

    expect((await screen.findAllByText(/服务调用异常：Network Error/)).length).toBeGreaterThanOrEqual(1);
    // Composer must accept new text and enable send button immediately (not permanently stuck!)
    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '恢复后继续提问');
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('preserves PARTIAL profile data alongside warning banner instead of collapsing to empty state (Major-03)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const partialServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanyProfile: async (companyId, asOf, signal) => {
          const ok = await base.query.getCompanyProfile(companyId, asOf, signal);
          if (companyId === 'COMP-XUYANG' && ok.data) {
            return {
              status: 'PARTIAL',
              data: ok.data,
              error: { code: 'MODEL_UNAVAILABLE', message: '部分索引重建中，仅返回已同步记忆', retryable: true },
            };
          }
          return ok;
        },
      },
    };

    render(createElement(App, { services: partialServices }));
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);

    // Valid PARTIAL profile memories are rendered AND warning banner is visible
    expect((await within(rightPanel).findAllByText(/主营改性复合新材与树脂基材/)).length).toBeGreaterThanOrEqual(1);
    expect(within(rightPanel).getByText(/部分索引重建中，仅返回已同步记忆/)).toBeTruthy();
  });

  it('prevents out-of-order handleStartChatForCompany from stealing panel focus from the newer session (Major-04)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let resolveFirstCompanyChat: (() => void) | null = null;
    const servicesWithSlowFirstChat: WorkbenchServices = {
      ...base,
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          if (req.text.includes('旭阳新材')) {
            await new Promise<void>((resolve) => {
              resolveFirstCompanyChat = resolve;
            });
          }
          return base.agent.runAgentTurn(req, signal);
        },
      },
    };

    render(createElement(App, { services: servicesWithSlowFirstChat }));
    // Start chat for 旭阳新材 (slow) from Memory Library
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('button', { name: '发起对话' }));

    // Before 旭阳新材 finishes, immediately open library and start chat for 星澜光电装备 (fast)
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library2 = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library2).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(library2).findByRole('button', { name: '发起对话' }));

    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(
      ((await within(rightPanel).findByLabelText('记忆面板切换企业')) as HTMLSelectElement).value,
    ).toBe('COMP-XINGLAN');

    // Now the earlier 旭阳新材 request resolves late -> MUST NOT steal panel focus away from 星澜光电装备!
    resolveFirstCompanyChat!();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      ((within(rightPanel).getByLabelText('记忆面板切换企业')) as HTMLSelectElement).value,
    ).toBe('COMP-XINGLAN');
  });

  // ============================================================================
  // PR #17 Round-3 Rectification Regression Tests (Blocker-01, Major-01..03)
  // ============================================================================

  it('invalidates in-flight latest-cutoff detail AND Agent requests when switching to historical as_of (Round-3 Blocker-01)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let resolveDelayedDetail: (() => void) | null = null;
    let resolveDelayedAgent: (() => void) | null = null;
    let agentAborted = false;

    const servicesWithSlowLatest: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getMemoryRecord: async (companyId, memoryId, asOf, signal) => {
          if (memoryId === 'MEM-008' && asOf === null) {
            await new Promise<void>((resolve) => {
              resolveDelayedDetail = resolve;
            });
          }
          return base.query.getMemoryRecord(companyId, memoryId, asOf, signal);
        },
      },
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          if (req.text.includes('延迟最新问询') && req.asOf === null) {
            signal?.addEventListener('abort', () => {
              agentAborted = true;
            });
            await new Promise<void>((resolve) => {
              resolveDelayedAgent = resolve;
            });
          }
          return base.agent.runAgentTurn(req, signal);
        },
      },
    };

    render(createElement(App, { services: servicesWithSlowLatest }));

    // 1. Trigger a delayed latest-cutoff detail lookup via Live Trace chip, then switch as_of BEFORE it resolves
    await sendChat(user, '对比旭阳新材的营收与客户集中度');
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = await within(rightPanel).findByLabelText('实时记忆动态');
    await user.click(within(liveCard).getByRole('button', { name: /集中度与依赖/ }));
    expect(resolveDelayedDetail).not.toBeNull();

    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '2025-10-01T23:59:59.000Z');
    expect(await within(rightPanel).findByText(/历史快照回放（截至 2025-10-01）/)).toBeTruthy();

    // Release delayed latest-cutoff detail lookup -> MUST NOT open stale latest dialog in historical view!
    resolveDelayedDetail!();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('dialog')).toBeNull();

    // 2. Switch back to latest, send a delayed latest-cutoff Agent turn, then switch to historical as_of mid-flight
    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '');
    await waitFor(() => expect(within(rightPanel).queryByText(/历史快照回放/)).toBeNull());

    await sendChat(user, '延迟最新问询：旭阳新材问询函进展如何？');
    await waitFor(() => expect(resolveDelayedAgent).not.toBeNull());

    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '2025-10-01T23:59:59.000Z');
    expect(await within(rightPanel).findByText(/历史快照回放（截至 2025-10-01）/)).toBeTruthy();
    expect(agentAborted).toBe(true);

    // Release the stale latest-cutoff Agent promise -> MUST NOT append latest inquiry into historical session!
    resolveDelayedAgent!();
    await new Promise((r) => setTimeout(r, 20));
    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).queryByText(/延迟最新问询/)).toBeNull();
    expect(within(thread).queryByText(/一年以上应收账款/)).toBeNull();
  });

  it('resets tracking_status when switching edit_intent away from status_change in MemoryDetailDrawer (Round-3 Major-01)', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.click(await within(rightPanel).findByRole('button', { name: /监管关注与问询.*应收账龄/ }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '修订 / 核验' }));

    // Select status_change and change tracking_status from waiting -> completed
    await user.selectOptions(within(dialog).getByLabelText('编辑修订类型'), 'status_change');
    await user.selectOptions(within(dialog).getByLabelText('编辑跟踪状态'), 'completed');
    // Switch edit_intent BACK to refine -> tracking_status MUST reset so audit subtype & status never diverge!
    await user.selectOptions(within(dialog).getByLabelText('编辑修订类型'), 'refine');
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));

    expect(await within(dialog).findByText('v3 · 当前最新')).toBeTruthy();
    const updated = demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-010', null)!;
    expect(updated.current.tracking_status).toBe('waiting');
    const latestEvent = demoMemoryClient.listMemoryEvents('COMP-XUYANG', null)[0]!;
    expect(latestEvent.subtype).toBe('refine');
  });

  it('drives production Agent stages solely via onStage without demo timer overwrite and tolerates partial stage payloads (Round-3 Major-02)', async () => {
    const user = userEvent.setup();
    // Explicitly enable non-zero Demo animation delays to prove Production mode ignores them!
    TURN_ANIMATION_CONFIG.recallDelayMs = 480;
    TURN_ANIMATION_CONFIG.updateDelayMs = 560;
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let emitUpdatingStage: (() => void) | null = null;
    let finishTurn: (() => void) | null = null;

    const prodServices: WorkbenchServices = {
      ...base,
      mode: 'production',
      agent: {
        ...base.agent,
        runAgentTurn: async (req) => {
          // Stage 1: Partial payload intentionally omitting detected_company_ids & user_message!
          req.onStage?.('recalling', {
            focus_company_id: 'COMP-XUYANG',
            assistant_message: {
              id: 'a-partial-1',
              role: 'assistant',
              timestamp: '10:00',
              text: '',
            },
          });
          await new Promise<void>((resolve) => {
            emitUpdatingStage = resolve;
          });
          // Stage 2: Stage-only callback (partial === undefined)
          req.onStage?.('updating');
          await new Promise<void>((resolve) => {
            finishTurn = resolve;
          });
          return base.agent.runAgentTurn(req);
        },
      },
    };

    render(createElement(App, { services: prodServices }));
    await sendChat(user, '旭阳新材毛利率如何？');

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = await within(rightPanel).findByLabelText('实时记忆动态');
    expect(within(liveCard).getByText('召回记忆中')).toBeTruthy();

    // Advance to 'updating' via stage-only onStage callback
    emitUpdatingStage!();
    expect(await within(liveCard).findByText('评估更新中')).toBeTruthy();

    // Resolve turn -> immediately finalizes to 'done' ('本轮无更新') without reverting back to '召回记忆中'
    finishTurn!();
    expect(await within(liveCard).findByText('本轮无更新')).toBeTruthy();
    expect(within(liveCard).queryByText('召回记忆中')).toBeNull();
    expect(within(liveCard).queryByText('评估更新中')).toBeNull();
  });

  it('preserves profile when synthesis rejects, shows warning in empty fallback, propagates PARTIAL in startChat & manual edit (Round-3 Major-03)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let failProfileToo = false;

    const faultTolerantServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        getCompanyProfile: async (companyId, asOf, signal) => {
          if (failProfileToo && companyId === 'COMP-QINGHE') {
            return {
              status: 'ERROR',
              error: { code: 'INTERNAL_ERROR', message: '清禾画像库临时不可用', retryable: true },
            };
          }
          return base.query.getCompanyProfile(companyId, asOf, signal);
        },
        getCompanySynthesis: async (companyId, asOf, q, signal) => {
          if (companyId === 'COMP-XUYANG') {
            throw new Error('综合观察生成服务超时');
          }
          return base.query.getCompanySynthesis(companyId, asOf, q, signal);
        },
      },
      mutation: {
        ...base.mutation,
        editMemoryVersion: async (input, signal) => {
          const ok = await base.mutation.editMemoryVersion(input, signal);
          if (ok.status === 'OK' && ok.data) {
            return {
              status: 'PARTIAL',
              data: ok.data,
              error: { code: 'MODEL_UNAVAILABLE', message: '写入已发布，向量索引待同步恢复', retryable: true },
            };
          }
          return ok;
        },
      },
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          const ok = await base.agent.runAgentTurn(req, signal);
          if (ok.status === 'OK' && ok.data && req.text.includes('星澜光电装备')) {
            return {
              status: 'PARTIAL',
              data: ok.data,
              error: { code: 'MODEL_UNAVAILABLE', message: '部分检索通道降级，结果可能不完整', retryable: true },
            };
          }
          return ok;
        },
      },
    };

    render(createElement(App, { services: faultTolerantServices }));

    // 1. Synthesis rejects via Promise.reject -> Right Panel STILL renders 旭阳新材 formal memories + warning!
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    expect((await within(rightPanel).findAllByText(/主营改性复合新材与树脂基材/)).length).toBeGreaterThanOrEqual(1);
    expect(within(rightPanel).getByText(/综合观察请求失败（综合观察生成服务超时）/)).toBeTruthy();

    // 2. Manual edit returning PARTIAL with committed data MUST succeed (close editor + show v3 + partial notice)
    await user.click(within(rightPanel).getByRole('button', { name: /主营业务.*改性复合新材与树脂基材/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '修订 / 核验' }));
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));
    expect(await within(dialog).findByText('v3 · 当前最新')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /保存为 v4/ })).toBeNull();
    expect(screen.getByText(/向量索引待同步恢复/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: '关闭记忆详情' }));

    // 3. Profile fails -> Empty fallback branch MUST still display partialWarning (not silent empty state!)
    failProfileToo = true;
    await user.selectOptions(within(rightPanel).getByLabelText('记忆面板切换企业'), 'COMP-QINGHE');
    expect(await within(rightPanel).findByText(/企业画像加载异常（清禾画像库临时不可用）/)).toBeTruthy();

    // 4. handleStartChatForCompany receiving PARTIAL MUST preserve warning in chat & trace
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(library).findByRole('button', { name: '发起对话' }));
    const thread = await screen.findByLabelText('对话消息记录');
    expect(await within(thread).findByText(/部分检索通道降级，结果可能不完整/)).toBeTruthy();
  });

  // ============================================================================
  // PR #17 Round-4 Rectification Regression Tests (R4-01..R4-04)
  // ============================================================================

  it('cancels in-flight Demo updating trace AND pending Agent request when switching company under latest mode (R4-01)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let resolveDelayedTurn: (() => void) | null = null;
    let delayedTurnAborted = false;

    const servicesWithSlowTurn: WorkbenchServices = {
      ...base,
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          if (req.text.includes('延迟最新企业切换验证')) {
            signal?.addEventListener('abort', () => {
              delayedTurnAborted = true;
            });
            await new Promise<void>((resolve) => {
              resolveDelayedTurn = resolve;
            });
          }
          return base.agent.runAgentTurn(req, signal);
        },
      },
    };

    // Sub-case A: Latest mode (asOf = null) -> Demo turn enters 'updating' -> switch company in Right Panel -> trace becomes '已取消'
    TURN_ANIMATION_CONFIG.recallDelayMs = 40;
    TURN_ANIMATION_CONFIG.updateDelayMs = 240;
    render(createElement(App, { services: servicesWithSlowTurn }));

    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');
    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(await within(rightPanel).findByText('评估更新中')).toBeTruthy();

    // Switch company while asOf is STILL null (latest mode)
    await user.selectOptions(within(rightPanel).getByLabelText('记忆面板切换企业'), 'COMP-QINGHE');
    expect(await within(rightPanel).findByText('已取消')).toBeTruthy();
    expect(within(rightPanel).queryByText('评估更新中')).toBeNull();

    // Wait longer than updateDelayMs (240ms) to prove the Stage 3 timer was cleared and never flips back to '已更新'
    await new Promise((r) => setTimeout(r, 320));
    expect(within(rightPanel).getByText('已取消')).toBeTruthy();
    expect(within(rightPanel).queryByText('评估更新中')).toBeNull();
    expect(within(rightPanel).queryByText('已更新')).toBeNull();

    // Sub-case B: Latest mode (asOf = null) -> pending runAgentTurn -> switch company -> AbortSignal fires & stale result ignored
    TURN_ANIMATION_CONFIG.recallDelayMs = 0;
    TURN_ANIMATION_CONFIG.updateDelayMs = 0;
    await sendChat(user, '延迟最新企业切换验证：清禾精密材料毛利率如何？');
    await waitFor(() => expect(resolveDelayedTurn).not.toBeNull());

    await user.selectOptions(within(rightPanel).getByLabelText('记忆面板切换企业'), 'COMP-XINGLAN');
    expect(delayedTurnAborted).toBe(true);

    resolveDelayedTurn!();
    await new Promise((r) => setTimeout(r, 20));
    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).queryByText(/延迟最新企业切换验证/)).toBeNull();
  });

  it('preserves new turn busy lock when an earlier stale turn ignoring AbortSignal resolves late (R4-02)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let resolveTurn1: (() => void) | null = null;
    let resolveTurn2: (() => void) | null = null;

    const servicesIgnoringAbort: WorkbenchServices = {
      ...base,
      mode: 'production',
      agent: {
        ...base.agent,
        runAgentTurn: async (req) => {
          // Intentionally ignore AbortSignal to simulate a non-cancellable upstream adapter
          if (req.text.includes('旧轮次一')) {
            await new Promise<void>((resolve) => {
              resolveTurn1 = resolve;
            });
          } else if (req.text.includes('新轮次二')) {
            await new Promise<void>((resolve) => {
              resolveTurn2 = resolve;
            });
          }
          return base.agent.runAgentTurn(req);
        },
      },
    };

    render(createElement(App, { services: servicesIgnoringAbort }));
    // Seed a company context first so the Right Panel company selector is visible
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    expect(await within(rightPanel).findByLabelText('记忆面板切换企业')).toBeTruthy();

    // Start Turn 1 (hangs and ignores AbortSignal)
    await sendChat(user, '旧轮次一：旭阳新材毛利率如何？');
    await waitFor(() => expect(resolveTurn1).not.toBeNull());
    expect(await screen.findByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();

    // Context switch clears busy state for Turn 1 and lets user start Turn 2
    await user.selectOptions(within(rightPanel).getByLabelText('记忆面板切换企业'), 'COMP-QINGHE');
    await waitFor(() => expect(screen.queryByText(/正在检索企业长期记忆并组织回复/)).toBeNull());

    // Start Turn 2
    await sendChat(user, '新轮次二：清禾精密材料毛利率如何？');
    await waitFor(() => expect(resolveTurn2).not.toBeNull());
    expect(await screen.findByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();

    // Type draft text so disabled state depends SOLELY on isGenerating
    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '等待中不能发送');
    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    // Now stale Turn 1 finishes LATE -> MUST NOT decrement/unlock Turn 2's busy state!
    resolveTurn1!();
    await new Promise((r) => setTimeout(r, 25));
    expect(sendBtn.disabled).toBe(true);
    expect(screen.getByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();

    // Now Turn 2 finishes -> busy state unlocks cleanly and Turn 2 reply appears (without Turn 1)
    resolveTurn2!();
    await waitFor(() => expect(sendBtn.disabled).toBe(false));
    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/新轮次二/)).toBeTruthy();
    expect(within(thread).queryByText(/旧轮次一/)).toBeNull();
  });

  it('locks composer during handleStartChatForCompany, drives production onStage, and appends interleaved turns without overwrite (R4-03)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    let emitUpdating: (() => void) | null = null;
    let finishCompanyChat: (() => void) | null = null;
    let agentCalls = 0;

    const prodServices: WorkbenchServices = {
      ...base,
      mode: 'production',
      agent: {
        ...base.agent,
        runAgentTurn: async (req, signal) => {
          agentCalls += 1;
          if (agentCalls === 1) {
            req.onStage?.('recalling', { focus_company_id: 'COMP-XUYANG' });
            await new Promise<void>((resolve) => {
              emitUpdating = resolve;
            });
            req.onStage?.('updating');
            await new Promise<void>((resolve) => {
              finishCompanyChat = resolve;
            });
          }
          return base.agent.runAgentTurn(req, signal);
        },
      },
    };

    const view1 = render(createElement(App, { services: prodServices }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    await user.click(await within(library).findByRole('button', { name: '发起对话' }));

    // 1. Production onStage drives initial 'recalling' stage AND composer is locked while in-flight
    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(await within(rightPanel).findByText('召回记忆中')).toBeTruthy();
    expect(screen.getByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();

    const input = screen.getByLabelText('向企业研审 Agent 提问或输入新调研信息');
    await user.type(input, '在专项对话启动期间尝试抢发{Enter}');
    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    expect(agentCalls).toBe(1);

    // 2. Production onStage transitions to 'updating', then resolves to 'done' and unlocks composer
    emitUpdating!();
    expect(await within(rightPanel).findByText('评估更新中')).toBeTruthy();
    finishCompanyChat!();
    expect(await within(rightPanel).findByText('本轮无更新')).toBeTruthy();
    await waitFor(() => expect(sendBtn.disabled).toBe(false));

    // 3. Sending the follow-up message appends cleanly without losing the initial company chat messages
    await user.click(sendBtn);
    await waitFor(() => expect(agentCalls).toBe(2));
    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/请梳理「旭阳新材」当前核心长期记忆/)).toBeTruthy();
    expect(within(thread).getByText('在专项对话启动期间尝试抢发')).toBeTruthy();
    view1.unmount();

    // 4. Demo animated interleaved turns after Stage 2 unlock on handleStartChatForCompany never overwrite messages
    demoMemoryClient.resetDemoState();
    TURN_ANIMATION_CONFIG.recallDelayMs = 40;
    TURN_ANIMATION_CONFIG.updateDelayMs = 160;
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const lib2 = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(lib2).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(lib2).findByRole('button', { name: '发起对话' }));

    const rightPanel2 = screen.getByLabelText('企业记忆面板');
    expect(await within(rightPanel2).findByText('评估更新中')).toBeTruthy();
    await sendChat(user, '追问星澜光电装备研发费用');

    await waitFor(
      () => {
        expect(within(rightPanel2).queryByText('评估更新中')).toBeNull();
        expect(within(rightPanel2).queryByText('召回记忆中')).toBeNull();
      },
      { timeout: 1500 },
    );
    const thread2 = screen.getByLabelText('对话消息记录');
    expect(within(thread2).getByText(/请梳理「星澜光电装备」当前核心长期记忆/)).toBeTruthy();
    expect(within(thread2).getByText(/追问星澜光电装备研发费用/)).toBeTruthy();
  });

  it('clears stale recalled memories when final result explicitly returns empty recall arrays (R4-04)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);
    const sampleMemory = demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-001', null)!;
    const sampleSynth = demoMemoryClient.getCompanySynthesis('COMP-XINGLAN', null);
    const sampleSynthRef = {
      ...sampleSynth.dimensions[0]!.citations[0]!,
      company_id: 'COMP-XINGLAN',
    };
    let emitUpdating: (() => void) | null = null;
    let finishTurn1: (() => void) | null = null;
    let callIdx = 0;

    const prodServices: WorkbenchServices = {
      ...base,
      mode: 'production',
      agent: {
        ...base.agent,
        runAgentTurn: async (req) => {
          callIdx += 1;
          if (callIdx === 1) {
            // Stage 1 provides a concrete recalled memory
            req.onStage?.('recalling', {
              focus_company_id: 'COMP-XUYANG',
              detected_company_ids: ['COMP-XUYANG'],
              assistant_message: {
                id: 'a-r4-1',
                role: 'assistant',
                timestamp: '10:00',
                text: '',
                recalled_memories: [sampleMemory],
              },
            });
            await new Promise<void>((resolve) => {
              emitUpdating = resolve;
            });
            // Stage 2 omits recall fields -> must keep sampleMemory while updating
            req.onStage?.('updating');
            await new Promise<void>((resolve) => {
              finishTurn1 = resolve;
            });
            // Final result EXPLICITLY returns empty recalled_memories & synthesis_refs -> must clear sampleMemory!
            return {
              status: 'OK',
              data: {
                user_message: { id: 'u-r4-1', role: 'user', timestamp: '10:00', text: req.text },
                assistant_message: {
                  id: 'a-r4-1',
                  role: 'assistant',
                  timestamp: '10:00',
                  answer_kind: 'memory_gap',
                  text: '经核验，当前无有效匹配记忆（信息缺口）。',
                  recalled_memories: [],
                  synthesis_refs: [],
                },
                detected_company_ids: ['COMP-XUYANG'],
                focus_company_id: 'COMP-XUYANG',
                suggested_panel_tab: 'activity',
                highlighted_memory_ids: [],
              },
            };
          }
          // Call 2: recalled_memories: [] with non-empty synthesis_refs must display synthesis_refs instead of clearing them
          req.onStage?.('recalling', {
            focus_company_id: 'COMP-XUYANG',
            assistant_message: {
              id: 'a-r4-2',
              role: 'assistant',
              timestamp: '10:01',
              text: '',
              recalled_memories: [sampleMemory],
            },
          });
          return {
            status: 'OK',
            data: {
              user_message: { id: 'u-r4-2', role: 'user', timestamp: '10:01', text: req.text },
              assistant_message: {
                id: 'a-r4-2',
                role: 'assistant',
                timestamp: '10:01',
                answer_kind: 'company_synthesis',
                text: '已生成星澜光电装备综合观察。',
                recalled_memories: [],
                synthesis_refs: [sampleSynthRef],
              },
              detected_company_ids: ['COMP-XINGLAN'],
              focus_company_id: 'COMP-XINGLAN',
              suggested_panel_tab: 'activity',
              highlighted_memory_ids: [sampleSynthRef.memory_id],
            },
          };
        },
      },
    };

    render(createElement(App, { services: prodServices }));
    await sendChat(user, '验证空召回数组清除旧召回记录');

    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = await within(rightPanel).findByLabelText('实时记忆动态');
    expect(within(liveCard).getByText(/主营改性复合新材与树脂基材/)).toBeTruthy();

    // Stage 2 omits recall fields -> previous recalled memory stays visible
    emitUpdating!();
    expect(await within(liveCard).findByText('评估更新中')).toBeTruthy();
    expect(within(liveCard).getByText(/主营改性复合新材与树脂基材/)).toBeTruthy();

    // Final result returns explicit empty arrays -> stale sampleMemory MUST be cleared!
    finishTurn1!();
    expect(await within(liveCard).findByText('本轮无更新')).toBeTruthy();
    expect(within(liveCard).queryByText(/主营改性复合新材与树脂基材/)).toBeNull();

    // Turn 2: explicit empty recalled_memories + non-empty synthesis_refs -> shows synthesis_refs cleanly
    await sendChat(user, '验证综合观察引用不被空 recalled_memories 吞掉');
    await user.click(await within(rightPanel).findByRole('tab', { name: /^动态/ }));
    const liveCard2 = await within(rightPanel).findByLabelText('实时记忆动态');
    expect(within(liveCard2).queryByText(/主营改性复合新材与树脂基材/)).toBeNull();
    expect(within(liveCard2).getByText(sampleSynthRef.title)).toBeTruthy();
  });

  // ============================================================================
  // Follow-up PR: Sources Dual-Type Filter (Document vs Context) & Context Display
  // ============================================================================

  it('filters sources by document vs context with accurate counts, renders context trust banner, and shows clean empty state without leaking documents', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    // 1. Right Panel on 旭阳新材 (6 documents + 1 context source CTX-001 with user + assistant segments)
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));

    const kindGroup = within(rightPanel).getByRole('group', { name: '来源类型筛选' });
    const allBtn = within(kindGroup).getByRole('button', { name: '全部 (7)' });
    const docBtn = within(kindGroup).getByRole('button', { name: '文档资料 (6)' });
    const ctxBtn = within(kindGroup).getByRole('button', { name: '对话来源 (1)' });
    expect(allBtn.getAttribute('aria-pressed')).toBe('true');

    // Switch to 对话来源 -> only CTX-001 appears, with V1.3 assistant non-standalone-evidence banner & speaker badges
    await user.click(ctxBtn);
    expect(ctxBtn.getAttribute('aria-pressed')).toBe('true');
    const sourceList = within(rightPanel).getByLabelText('出处列表');
    expect(within(sourceList).getAllByRole('button')).toHaveLength(1);
    expect(within(sourceList).getByRole('button', { name: /2025 年报审查工作对话与人工底稿/ })).toBeTruthy();

    const detail = within(rightPanel).getByLabelText('来源详情');
    expect(within(detail).getByText(/AI 辅助回复仅作上下文参考，不单独构成事实依据/)).toBeTruthy();
    expect(within(detail).getByText('AI 助手（辅助整理 · 非事实证据）')).toBeTruthy();
    expect(within(detail).getAllByText('审查员（人工记录）').length).toBeGreaterThanOrEqual(1);

    // Switch to 文档资料 -> CTX-001 is hidden, 6 documents listed
    await user.click(docBtn);
    expect(within(within(rightPanel).getByLabelText('出处列表')).getAllByRole('button')).toHaveLength(6);
    expect(within(rightPanel).queryByText(/2025 年报审查工作对话与人工底稿/)).toBeNull();

    // 2. Memory Library on 星澜光电装备 (starts with 0 context sources) -> 对话来源 (0) must NOT leak any document
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(library).findByRole('tab', { name: /出处/ }));

    const libGroup = within(library).getByRole('group', { name: '来源类型筛选' });
    await user.click(within(libGroup).getByRole('button', { name: '对话来源 (0)' }));
    expect(within(library).getByText('暂无对话来源记录')).toBeTruthy();
    expect(within(library).queryByLabelText('来源详情')).toBeNull();

    // Reset via empty-state action button restores all document sources
    await user.click(within(library).getByRole('button', { name: '查看全部出处' }));
    expect(within(library).getByLabelText('来源详情')).toBeTruthy();
  });

  it('surfaces live chat capture under 对话来源 and resets incompatible source filter on repeated anchor jumps', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    // 1. Live chat capture for 旭阳新材 creates COMP-XUYANG-LIVE-CTX with U01 anchor
    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');
    const rightPanel = screen.getByLabelText('企业记忆面板');
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));

    const kindGroup = within(rightPanel).getByRole('group', { name: '来源类型筛选' });
    await user.click(within(kindGroup).getByRole('button', { name: '对话来源 (2)' }));
    const ctxList = within(rightPanel).getByLabelText('出处列表');
    expect(within(ctxList).getByRole('button', { name: /当前演示会话自动沉淀上下文/ })).toBeTruthy();
    expect(within(rightPanel).getByText(/^U\d{2}$/)).toBeTruthy();

    // 2. Lock filter onto 文档资料, then open MEM-008 from 印象 and jump to context anchor R01 (twice!)
    await user.click(within(kindGroup).getByRole('button', { name: '文档资料 (6)' }));
    await user.click(within(rightPanel).getByRole('tab', { name: /^印象/ }));
    await user.click(await within(rightPanel).findByRole('button', { name: /集中度与依赖/ }));

    const dialog1 = await screen.findByRole('dialog');
    await user.click(within(dialog1).getByRole('button', { name: /\[S2\].*R01/ }));
    expect(within(rightPanel).getByRole('button', { name: '全部 (8)' }).getAttribute('aria-pressed')).toBe('true');
    const detail1 = within(rightPanel).getByLabelText('来源详情');
    expect(within(detail1).getByText(/2025 年报审查工作对话与人工底稿/)).toBeTruthy();
    const r01Card1 = within(detail1).getByText('R01').closest('article');
    expect(r01Card1?.className).toContain('highlighted');

    // Re-filter to 文档资料 and click the EXACT SAME R01 anchor a second time -> must still reset & highlight R01!
    await user.click(within(rightPanel).getByRole('button', { name: '文档资料 (6)' }));
    await user.click(within(rightPanel).getByRole('tab', { name: /^印象/ }));
    await user.click(await within(rightPanel).findByRole('button', { name: /集中度与依赖/ }));
    const dialog2 = await screen.findByRole('dialog');
    await user.click(within(dialog2).getByRole('button', { name: /\[S2\].*R01/ }));
    expect(within(rightPanel).getByRole('button', { name: '全部 (8)' }).getAttribute('aria-pressed')).toBe('true');
    const r01Card2 = within(within(rightPanel).getByLabelText('来源详情')).getByText('R01').closest('article');
    expect(r01Card2?.className).toContain('highlighted');
  });

  // ============================================================================
  // PR #19 Round-1 Rectification Regression Tests (Major-01..03, Minor-01..02)
  // ============================================================================

  it('clears source filter, selected source, and anchor highlight across as_of, session, Agent company switch, and startChat (PR19 Major-01)', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    // 1. Open 旭阳新材 -> jump to R01 (highlighted) -> switch as_of to 2026-03-20 -> switch back to latest -> R01 MUST NOT stay highlighted!
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.click(await within(rightPanel).findByRole('button', { name: /集中度与依赖/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /\[S2\].*R01/ }));

    const r01Highlighted = within(within(rightPanel).getByLabelText('来源详情')).getByText('R01').closest('article');
    expect(r01Highlighted?.className).toContain('highlighted');

    // Switch as_of to 2026-03-20 (R01 not yet available), then back to latest -> stale highlight & selectedSourceId must be cleared
    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '2026-03-20T23:59:59.000Z');
    await waitFor(() => expect(within(rightPanel).getByText(/历史快照回放（截至 2026-03-20）/)).toBeTruthy());
    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '');
    await waitFor(() => expect(within(rightPanel).queryByText(/历史快照回放/)).toBeNull());

    await user.click(within(rightPanel).getByRole('button', { name: /对话来源 \(1\)/ }));
    const r01AfterReset = within(within(rightPanel).getByLabelText('来源详情')).getByText('R01').closest('article');
    expect(r01AfterReset?.className).not.toContain('highlighted');

    // 2. While filtered to 对话来源 with non-empty sourceQuery on 旭阳新材, Agent auto-switches focus to 星澜光电装备 -> filter & query MUST reset!
    await user.type(within(rightPanel).getByLabelText('筛选来源'), '人工穿透');
    expect((within(rightPanel).getByLabelText('筛选来源') as HTMLInputElement).value).toBe('人工穿透');
    await sendChat(user, '星澜光电装备的核心业务和订单如何？');
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));
    expect((within(rightPanel).getByLabelText('筛选来源') as HTMLInputElement).value).toBe('');
    expect(within(rightPanel).getByRole('button', { name: '全部 (2)' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(rightPanel).queryByText('暂无对话来源记录')).toBeNull();
    expect(within(rightPanel).getByLabelText('来源详情')).toBeTruthy();

    // 3. Filter to 对话来源 (0) on 星澜, then switch to a preset session -> filter resets to 全部
    await user.click(within(rightPanel).getByRole('button', { name: '对话来源 (0)' }));
    expect(within(rightPanel).getByText('暂无对话来源记录')).toBeTruthy();
    const sidebar = screen.getByLabelText('对话会话侧栏');
    await user.click(within(sidebar).getByRole('button', { name: /旭阳新材 · 2025 年报与问询排查/ }));
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));
    expect(within(rightPanel).getByRole('button', { name: '全部 (7)' }).getAttribute('aria-pressed')).toBe('true');

    // 4. Filter to 对话来源 on 旭阳新材, then open Library and click 发起对话 for 星澜光电装备 -> filter resets to 全部
    await user.click(within(rightPanel).getByRole('button', { name: '对话来源 (1)' }));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /星澜光电装备/ }));
    await user.click(await within(library).findByRole('button', { name: '发起对话' }));
    const rightPanelAfterStart = screen.getByLabelText('企业记忆面板');
    await user.click(await within(rightPanelAfterStart).findByRole('tab', { name: /^出处/ }));
    expect(within(rightPanelAfterStart).getByRole('button', { name: '全部 (2)' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('governs context trust strictly by structural role, separates available_at from published_at under as_of, and rejects unknown source_kind (PR19 Major-02, Major-03, Minor-01)', async () => {
    const user = userEvent.setup();
    const base = createDemoWorkbenchServices(demoMemoryClient);

    const customServices: WorkbenchServices = {
      ...base,
      query: {
        ...base.query,
        listSources: async (companyId, asOf, signal) => {
          const orig = await base.query.listSources(companyId, asOf, signal);
          if (companyId !== 'COMP-XINGLAN' || orig.status !== 'OK' || !orig.data) return orig;
          return {
            status: 'OK',
            data: [
              // Document with published_at: null
              {
                id: 'XL-DOC-NULL-PUB',
                company_id: 'COMP-XINGLAN',
                source_kind: 'document',
                document_type: 'other',
                kind_label: '现场备忘',
                title: '未注明发布日期的调研附件',
                published_at: null,
                available_at: '2026-03-10T09:00:00.000Z',
                report_period: null,
                synthetic_note: '',
                segments: [
                  {
                    anchor: 'D01',
                    source_ref: { kind: 'document_chunk', document_id: 'XL-DOC-NULL-PUB', chunk_id: 'C1' },
                    title: '设备交付说明',
                    page: 2,
                    section: '产能交付',
                    available_at: '2026-03-10T09:00:00.000Z',
                    text: '设备处于验证阶段。',
                  },
                ],
              },
              // Context with system, tool, undefined role, and mismatched role vs speaker_label
              {
                id: 'XL-CTX-ROLES',
                company_id: 'COMP-XINGLAN',
                source_kind: 'context',
                document_type: 'research_record',
                kind_label: '混合上下文',
                title: '多角色上下文信任边界测试',
                published_at: '2026-04-14T08:00:00.000Z',
                available_at: '2026-03-05T10:00:00.000Z',
                report_period: null,
                synthetic_note: '',
                segments: [
                  {
                    anchor: 'C01',
                    source_ref: { kind: 'context_message', context_id: 'XL-CTX-ROLES', message_id: 'M1' },
                    title: '伪装人工标签的 AI 消息',
                    page: null,
                    section: null,
                    role: 'assistant',
                    speaker_label: '人工审查员',
                    available_at: '2026-03-05T10:00:00.000Z',
                    text: 'AI 归纳内容。',
                  },
                  {
                    anchor: 'C02',
                    source_ref: { kind: 'context_message', context_id: 'XL-CTX-ROLES', message_id: 'M2' },
                    title: '系统调度记录',
                    page: null,
                    section: null,
                    role: 'system',
                    available_at: '2026-03-05T10:05:00.000Z',
                    text: '系统自动拉取公告列表。',
                  },
                  {
                    anchor: 'C03',
                    source_ref: { kind: 'context_message', context_id: 'XL-CTX-ROLES', message_id: 'M3' },
                    title: '工具查询返回',
                    page: null,
                    section: null,
                    role: 'tool',
                    available_at: '2026-03-05T10:10:00.000Z',
                    text: '工商接口返回原始 JSON 摘要。',
                  },
                  {
                    anchor: 'C04',
                    source_ref: { kind: 'context_message', context_id: 'XL-CTX-ROLES', message_id: 'M4' },
                    title: '缺失结构化角色的消息',
                    page: null,
                    section: null,
                    available_at: '2026-03-05T10:15:00.000Z',
                    text: '未标注角色的摘录。',
                  },
                  {
                    anchor: 'C05',
                    source_ref: { kind: 'context_message', context_id: 'XL-CTX-ROLES', message_id: 'M5' },
                    title: '异常标签的用户消息',
                    page: null,
                    section: null,
                    role: 'user',
                    speaker_label: 'AI 助手（辅助整理）',
                    available_at: '2026-03-05T10:20:00.000Z',
                    text: '用户输入记录。',
                  },
                ],
              },
              // Invalid runtime source_kind -> MUST be rejected from document count/list & trigger alert!
              {
                id: 'XL-UNKNOWN-KIND',
                company_id: 'COMP-XINGLAN',
                source_kind: 'work_record' as unknown as 'document',
                document_type: 'other',
                kind_label: '未知原始类型',
                title: '非法未映射来源',
                published_at: null,
                available_at: '2026-03-10T09:00:00.000Z',
                report_period: null,
                synthetic_note: '',
                segments: [],
              },
            ],
          };
        },
      },
    };

    render(createElement(App, { services: customServices }));

    // 1. Historical as_of = 2026-03-20 on 旭阳新材 CTX-001 (published_at=2026-04-14 > as_of, available_at=2026-03-05)
    const rightPanel = await openRightPanel(user);
    await openPanelCompany(user, rightPanel, /旭阳新材/);
    await user.selectOptions(within(rightPanel).getByLabelText('全局历史时间点'), '2026-03-20T23:59:59.000Z');
    await waitFor(() => expect(within(rightPanel).getByText(/历史快照回放（截至 2026-03-20）/)).toBeTruthy());
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));
    await user.click(within(rightPanel).getByRole('button', { name: '对话来源 (1)' }));

    const histDetail = within(rightPanel).getByLabelText('来源详情');
    expect(within(histDetail).getByText('收录时间：2026-03-05')).toBeTruthy();
    // Future published_at (2026-04-14) MUST NOT leak under 2026-03-20 historical cutoff!
    expect(within(histDetail).queryByText(/2026-04-14/)).toBeNull();

    // 2. Switch to 星澜光电装备 -> verify unknown source_kind alert, published_at: null, and structural role governance
    await user.selectOptions(within(rightPanel).getByLabelText('记忆面板切换企业'), 'COMP-XINGLAN');
    await user.click(await within(rightPanel).findByRole('tab', { name: /^出处/ }));

    // Unknown source_kind is excluded from all/document/context counts (1 doc + 1 ctx = 2) and triggers alert
    expect(within(rightPanel).getByRole('button', { name: '全部 (2)' })).toBeTruthy();
    expect(within(rightPanel).getByRole('button', { name: '文档资料 (1)' })).toBeTruthy();
    expect(within(rightPanel).getByRole('button', { name: '对话来源 (1)' })).toBeTruthy();
    expect(within(rightPanel).getByRole('alert').textContent).toContain('检测到 1 条未识别类型的来源记录');
    expect(within(rightPanel).queryByText('非法未映射来源')).toBeNull();

    // Document with published_at: null shows non-duplicated 发布时间未注明, 收录时间, and 系统收录于 (never 生效于!)
    const docDetail = within(rightPanel).getByLabelText('来源详情');
    expect(within(docDetail).getByText('发布时间未注明')).toBeTruthy();
    expect(within(docDetail).queryByText(/发布时间：发布时间未注明/)).toBeNull();
    expect(within(docDetail).getByText('收录时间：2026-03-10')).toBeTruthy();
    expect(within(docDetail).getByText('系统收录于 2026-03-10')).toBeTruthy();
    expect(within(docDetail).queryByText(/生效于/)).toBeNull();

    // Context with mixed roles: structural role governs trust, NOT speaker_label!
    await user.click(within(rightPanel).getByRole('button', { name: '对话来源 (1)' }));
    const ctxDetail = within(rightPanel).getByLabelText('来源详情');
    expect(within(ctxDetail).getByText(/系统、工具及未识别角色记录不授予人工可信标签/)).toBeTruthy();

    const c01 = within(ctxDetail).getByText('C01').closest('article')!;
    expect(c01.className).toContain('is-assistant');
    expect(within(c01).getByText('AI 辅助整理（非独立事实证据）')).toBeTruthy();

    const c02 = within(ctxDetail).getByText('C02').closest('article')!;
    expect(c02.className).toContain('is-context-neutral');
    expect(c02.className).not.toContain('is-context-user');
    expect(within(c02).getByText('系统记录（非人工证据）')).toBeTruthy();

    const c03 = within(ctxDetail).getByText('C03').closest('article')!;
    expect(c03.className).toContain('is-context-neutral');
    expect(within(c03).getByText('工具返回（非人工证据）')).toBeTruthy();

    const c04 = within(ctxDetail).getByText('C04').closest('article')!;
    expect(c04.className).toContain('is-context-neutral');
    expect(within(c04).getByText('未识别角色来源（未授予人工信任）')).toBeTruthy();

    const c05 = within(ctxDetail).getByText('C05').closest('article')!;
    expect(c05.className).toContain('is-context-user');
    expect(within(c05).getByText('用户 / 人工记录')).toBeTruthy();
  });
});
