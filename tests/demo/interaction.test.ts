// @vitest-environment jsdom
import { createElement } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import App, { PDF_POLL_CONFIG } from '../../web/src/App.js';

const ORIGINAL_POLL = { ...PDF_POLL_CONFIG };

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
    json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
    text: async () => html,
  };
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  Object.assign(PDF_POLL_CONFIG, ORIGINAL_POLL);
});
afterEach(() => {
  Object.assign(PDF_POLL_CONFIG, ORIGINAL_POLL);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('demo component interactions (synthetic data, no backend)', () => {
  it('preserves topic and verified-only conditions when a retrieval shortcut is clicked', async () => {
    const user = userEvent.setup();
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: '记忆检索' }));
    await user.selectOptions(screen.getByLabelText('限定主题', { selector: 'select' }), '股权与控制');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: '公司如何盈利？' }));
    expect((screen.getByLabelText('限定主题', { selector: 'select' }) as HTMLSelectElement).value).toBe('股权与控制');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('当前条件下没有匹配记忆')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /经营模式.*已核验/ })).toBeNull();
  });
  it('treats a profile shortcut as an explicit global search', async () => {
    const user = userEvent.setup(); render(createElement(App));
    await user.click(screen.getByRole('button', { name: '记忆检索' }));
    await user.selectOptions(screen.getByLabelText('限定主题', { selector: 'select' }), '股权与控制');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: '企业画像' }));
    await user.click(screen.getByRole('button', { name: '如何盈利？' }));
    expect((screen.getByLabelText('限定主题', { selector: 'select' }) as HTMLSelectElement).value).toBe('全部主题');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole('button', { name: /经营模式.*已核验/ })).toBeTruthy();
  });
  it('reads historical body and its original evidence rather than current evidence', async () => {
    const user = userEvent.setup(); render(createElement(App));
    await user.click(screen.getByRole('button', { name: /主营业务.*已核验.*工业机器人/ }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /v1 · 历史/ }));
    expect(within(dialog).getByText('公司以工业机器人为核心，向客户提供自动化产线和系统集成服务，应用于汽车零部件和 3C 电子等场景。')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /2025 年度报告/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /2024 年度报告.*D01/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: '2024 年度报告', level: 2 })).toBeTruthy();
    expect(screen.getByText('D01').closest('article')?.classList.contains('highlighted')).toBe(true);
  });
  it('downloads actual Markdown bytes with version, source anchors and synthetic labels', async () => {
    const user = userEvent.setup();
    let downloaded: NodeBlob | undefined;
    let filename = '';
    vi.stubGlobal('Blob', NodeBlob);
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((blob: NodeBlob) => { downloaded = blob; return 'blob:demo-profile'; }) });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: '↓ 导出演示画像' }));
    expect(filename).toBe('澜虎机器人-演示企业画像.md');
    const text = await downloaded!.text();
    expect(text).toContain('虚构案例'); expect(text).toContain('MEM-001 / v2');
    expect(text).toContain('来源锚点：A03'); expect(text).toContain('【虚构材料】');
    expect(text).toContain('暂无足够资料');
    expect(screen.getByRole('status').textContent).toContain('已导出');
  });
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
    await user.click(screen.getByRole('button', { name: '来源档案' }));
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    const pdf = new File(['%PDF-1.4 sample'], 'C003_doc_003_二元酸项目投产公告.pdf', { type: 'application/pdf' });
    await user.upload(input, pdf);
    expect(fetchMock).toHaveBeenCalledWith('/api/pdf/upload', expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByText(/命中数据集（直接复用）/)).toBeTruthy();
    expect(screen.getByText(/项目已进入试生产阶段/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('无需重复解析');
  });
  it('polls a 202 background job through processing to completed and displays Markdown', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.initialMs = 10;
    PDF_POLL_CONFIG.intervalMs = 10;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_ok_1', message: '已加入队列' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'processing', message: '正在分块解析...' }))
      .mockResolvedValueOnce(jsonResponse(200, {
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
          markdown: '# 新文档标题\n\n后台解析正文内容。',
          message: '已完成自动解析并保存至数据集。',
        },
      }));
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: '来源档案' }));
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 novel'], 'newdoc.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/已自动解析并保存/)).toBeTruthy();
    expect(screen.getByText(/后台解析正文内容/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('handles HTTP 400, 413, and non-JSON 502 proxy errors gracefully', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(400, { detail: '缺少 %PDF- 文件头。' }))
      .mockResolvedValueOnce(jsonResponse(413, {}))
      .mockResolvedValueOnce(htmlResponse(502, '<html><body>502 Bad Gateway</body></html>'));
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: '来源档案' }));
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;

    await user.upload(input, new File(['bad'], 'bad.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/缺少 %PDF- 文件头/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'huge.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 413/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4'], 'proxy.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/HTTP 502/)).toBeTruthy();
  });
  it('stops polling on failed job, unknown status, or poll timeout', async () => {
    const user = userEvent.setup();
    PDF_POLL_CONFIG.initialMs = 5;
    PDF_POLL_CONFIG.intervalMs = 5;
    PDF_POLL_CONFIG.maxWaitMs = 30;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_fail' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'failed', message: 'MinerU 解析异常' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_unknown' }))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'weird_state' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing', job_id: 'job_slow' }))
      .mockResolvedValue(jsonResponse(200, { status: 'processing', message: '仍在处理' }));
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(App));
    await user.click(screen.getByRole('button', { name: '来源档案' }));
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;

    await user.upload(input, new File(['%PDF-1.4 a'], 'a.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/MinerU 解析异常/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 b'], 'b.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/未知的后台任务状态/)).toBeTruthy();

    await user.upload(input, new File(['%PDF-1.4 c'], 'c.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/轮询超时/)).toBeTruthy();
  });
  it('disables input during upload and aborts in-flight fetch on unmount', async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise(() => undefined); // never resolves
    });
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(createElement(App));
    await user.click(screen.getByRole('button', { name: '来源档案' }));
    const input = screen.getByLabelText('上传 PDF 或本地文本') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4 hold'], 'hold.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(input.disabled).toBe(true));
    expect(capturedSignal?.aborted).toBe(false);
    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });
});
