// @vitest-environment jsdom
import { createElement } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { PDF_POLL_CONFIG, TURN_ANIMATION_CONFIG } from '../../web/src/App.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';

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
  await user.click(screen.getByRole('button', { name: '展开记忆面板' }));
  return screen.getByLabelText('企业记忆面板');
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
  it('renders an ultra-minimal home screen with collapsed memory panel and clean 企业记忆 toggle', async () => {
    const user = userEvent.setup();
    render(createElement(App));

    expect(screen.getByRole('heading', { name: '今天想研审哪家企业？' })).toBeTruthy();
    expect(screen.queryByLabelText('企业记忆面板')).toBeNull();

    const openBtn = screen.getByRole('button', { name: '展开记忆面板' });
    expect(openBtn.textContent?.trim()).toBe('企业记忆');

    const rightPanel = await openRightPanel(user);
    expect(within(rightPanel).getByRole('button', { name: /旭阳新材/ })).toBeTruthy();
    expect(within(rightPanel).getByRole('button', { name: /清禾精密材料/ })).toBeTruthy();
    expect(within(rightPanel).getByRole('button', { name: /星澜光电装备/ })).toBeTruthy();
  });

  it('opens Enterprise Memory Library as a 6-company card wall, drills into detail with inline synthesis (no separate tab), and returns back', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));

    const library = screen.getByLabelText('企业记忆库工作台');
    const wall = within(library).getByLabelText('企业卡片墙');
    expect(within(wall).getAllByRole('button')).toHaveLength(6);

    // Filter alerts only
    await user.click(within(library).getByRole('button', { name: /仅看异常/ }));
    expect(within(wall).queryByRole('button', { name: /泽瑞生物/ })).toBeNull();
    await user.click(within(library).getByRole('button', { name: /全部企业/ }));

    // Search and click 星澜光电装备 card to enter detail page
    await user.type(within(library).getByLabelText('搜索企业库'), '星澜');
    await user.click(within(wall).getByRole('button', { name: /星澜光电装备/ }));

    expect(within(library).getByRole('heading', { name: '星澜光电装备', level: 1 })).toBeTruthy();
    // 6th-category synthesis is inline under company name, NOT a standalone tab
    expect(within(library).queryByRole('tab', { name: '综合观察' })).toBeNull();
    const inlineSynth = within(library).getByLabelText('第六类综合观察');
    expect(within(inlineSynth).getByText(/综合观察 · 派生分析/)).toBeTruthy();
    expect(within(inlineSynth).getByText(/高研发投入（11\.8%）已获专项审计多源印证/)).toBeTruthy();

    // Expand inline synthesis provenance disclosure
    await user.click(within(inlineSynth).getByRole('button', { name: /引用依据/ }));
    expect(within(inlineSynth).getByText(/非正式长期记忆/)).toBeTruthy();

    expect(within(library).getAllByText(/新签 1\.15 亿元半导体封测视觉检测设备框架订单/).length).toBeGreaterThanOrEqual(1);

    // Expand collapsible information gaps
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
    const switcher = within(rightPanel).getByLabelText('本会话涉及企业快捷切换');
    expect(within(switcher).getByRole('button', { name: '旭阳新材' })).toBeTruthy();
    expect(within(switcher).getByRole('button', { name: '清禾精密材料' })).toBeTruthy();

    await user.click(within(switcher).getByRole('button', { name: '清禾精密材料' }));
    expect((within(rightPanel).getByLabelText('记忆面板切换企业') as HTMLSelectElement).value).toBe('COMP-QINGHE');
  });

  it('dynamically reveals concrete recalled memories during generation, inline -/+ diff after turn, one-click verify, and collapses earlier turns', async () => {
    const user = userEvent.setup();
    TURN_ANIMATION_CONFIG.recallDelayMs = 120;
    TURN_ANIMATION_CONFIG.updateDelayMs = 120;
    render(createElement(App));

    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');

    // Stage 1: Chat thinking & right panel immediately surfaces concrete recalled memory
    expect(screen.getByText(/正在检索企业长期记忆并组织回复/)).toBeTruthy();
    const rightPanel = screen.getByLabelText('企业记忆面板');
    const liveCard = within(rightPanel).getByLabelText('实时记忆动态');
    expect(within(liveCard).getByText('召回记忆中')).toBeTruthy();
    expect(within(liveCard).getByText(/主营改性复合新材与树脂基材/)).toBeTruthy();

    // Stage 3: Post-turn inline diff reveals exact removed (-) and added (+) content
    expect(await within(liveCard).findByText('已更新 · UPDATE')).toBeTruthy();
    expect(within(liveCard).getByLabelText('原印象')).toBeTruthy();
    expect(within(liveCard).getByLabelText('本轮新增提取')).toBeTruthy();
    expect(within(liveCard).getByText(/2026Q1 新增两家华东新能源主机厂复合结构件定点/)).toBeTruthy();

    // Quick-verify directly from inline diff card
    await user.click(within(liveCard).getByRole('button', { name: '确认核实' }));
    expect(within(liveCard).getByText('已人工核实')).toBeTruthy();

    // Turn 2 collapses Turn 1 into a 1-line summary row
    TURN_ANIMATION_CONFIG.recallDelayMs = 0;
    TURN_ANIMATION_CONFIG.updateDelayMs = 0;
    await sendChat(user, '对比旭阳新材和清禾精密材料的毛利率与风险');
    expect(within(rightPanel).getByRole('button', { name: /第 1 轮.*更新 主营业务/ })).toBeTruthy();
  });

  it('highlights invalidated rumor status (INVALIDATE) in chat instead of stateless RAG fallback', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '旭阳新材之前传闻要收购华南特种树脂厂，现在是什么状态？');

    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/\[已失效\]/)).toBeTruthy();
    expect(within(thread).getByText(/INVALIDATE/)).toBeTruthy();
  });

  it('auto-captures new research info into an immutable pending version with inline diff in right panel', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '补充调研记录：旭阳新材 2026Q1 新增两家华东新能源主机厂复合结构件定点');

    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/已自动更新「旭阳新材」的长期记忆/)).toBeTruthy();

    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect(within(rightPanel).getByText('更新 · UPDATE')).toBeTruthy();
    expect(within(rightPanel).getByText(/MEM-001 v2→v3/)).toBeTruthy();
  });

  it('switches right panel to 星澜光电装备 with inline 6th-category synthesis inside 印象 (no standalone 综合 tab)', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await sendChat(user, '请生成星澜光电装备的综合观察研判');

    const thread = screen.getByLabelText('对话消息记录');
    expect(within(thread).getByText(/综合观察 · 派生分析（非正式记忆）/)).toBeTruthy();

    const rightPanel = screen.getByLabelText('企业记忆面板');
    expect((within(rightPanel).getByLabelText('记忆面板切换企业') as HTMLSelectElement).value).toBe('COMP-XINGLAN');
    expect(within(rightPanel).queryByRole('tab', { name: '综合' })).toBeNull();
    expect(within(rightPanel).getByText(/综合观察 · 派生分析/)).toBeTruthy();
  });

  it('supports manual immutable editing in MemoryDetailDrawer and preserves v1 historical evidence', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    const rightPanel = await openRightPanel(user);
    await user.click(within(rightPanel).getByRole('button', { name: /旭阳新材/ }));
    await user.click(within(rightPanel).getByRole('button', { name: /主营业务.*改性复合新材与树脂基材/ }));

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
    await user.type(bodyInput, '人工审阅修订后的旭阳新材主营业务描述[S1]');
    await user.click(within(dialog).getByRole('button', { name: /保存为 v3/ }));

    expect(within(dialog).getByText('v3 · 当前最新')).toBeTruthy();
    expect(within(dialog).getByText(/人工审阅修订后的旭阳新材主营业务描述/)).toBeTruthy();
  });

  it('switches global as_of historical cutoff and replays historical memory states in focused library', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: /企业记忆库.*6 家/ }));
    const library = screen.getByLabelText('企业记忆库工作台');
    await user.click(within(library).getByRole('button', { name: /旭阳新材/ }));
    expect(within(library).queryByText(/传闻拟收购华南特种树脂厂/)).toBeNull();

    await user.selectOptions(within(library).getByLabelText('记忆库历史时间点 as_of'), '2026-03-20T23:59:59Z');
    expect(within(library).getByText(/历史快照回放中/)).toBeTruthy();
    expect(within(library).getByText(/市场传闻拟收购华南特种树脂厂（待核实舆情线索）/)).toBeTruthy();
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
    expect(await screen.findByText(/命中数据集（直接复用）/)).toBeTruthy();
    expect(screen.getByText(/项目已进入试生产阶段/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('无需重复解析');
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
    expect(await screen.findByText(/已自动解析并保存/)).toBeTruthy();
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
});
