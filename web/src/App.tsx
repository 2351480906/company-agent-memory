import { useEffect, useRef, useState } from 'react';
import { coreTopics, memories, searchDemo, sourceFor, sources, topics, type Memory, type Source } from './demo-data.js';

const pages = ['企业画像', '记忆检索', '更新对比', '来源档案'] as const;
type Page = typeof pages[number];
const changes = memories.filter((memory) => memory.versions.length > 1);
const anchors = new Set(memories.flatMap((memory) => memory.versions[0]!.sourceIds));
const coveredCore = coreTopics.filter((topic) => memories.some((memory) => memory.topic === topic)).length;
const coverage = Math.round(coveredCore / coreTopics.length * 100);

export const PDF_POLL_CONFIG = {
  initialMs: 800,
  intervalMs: 1500,
  maxIntervalMs: 5000,
  maxWaitMs: 10 * 60 * 1000,
  uploadTimeoutMs: 60_000,
  pollRequestTimeoutMs: 15_000,
  markdownTimeoutMs: 30_000,
};

const UPLOAD_COMPANY_OPTIONS = [
  { value: '', label: '未归属（Uploaded_Documents）' },
  { value: 'C001', label: 'C001' },
  { value: 'C002', label: 'C002' },
  { value: 'C003', label: 'C003' },
  { value: 'C004', label: 'C004' },
] as const;

class RequestTimeoutError extends Error {
  constructor(message = '请求超时') {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<{ res: Response; data: Record<string, unknown> | null }> {
  if (parentSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const reqController = new AbortController();
  let timedOut = false;
  let settled = false;
  let rejectOnAbort: ((err: unknown) => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  const onParentAbort = () => {
    reqController.abort();
    if (!settled) {
      rejectOnAbort?.(new DOMException('Aborted', 'AbortError'));
    }
  };
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timerId = window.setTimeout(() => {
    timedOut = true;
    reqController.abort();
    if (!settled && !parentSignal.aborted) {
      rejectOnAbort?.(new RequestTimeoutError());
    }
  }, Math.max(1, timeoutMs));
  try {
    const res = await Promise.race([
      fetch(url, { ...init, signal: reqController.signal }),
      abortPromise,
    ]);
    // Keep timeout timer AND parent AbortController active throughout response body download & JSON parsing
    const data = await Promise.race([parseJsonSafe(res), abortPromise]);
    return { res, data };
  } catch (err) {
    if (timedOut && !parentSignal.aborted) {
      throw new RequestTimeoutError();
    }
    throw err;
  } finally {
    settled = true;
    window.clearTimeout(timerId);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  const contentType = res.headers?.get?.('content-type') || '';
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    const parsed: unknown = await res.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function formatHttpError(status: number, detail?: string): string {
  if (detail) return detail;
  if (status === 400) return '文件格式或请求参数无效（HTTP 400）。';
  if (status === 404) return '后台解析任务或目标文件不存在/已过期清理（HTTP 404），请重新上传。';
  if (status === 413) return 'PDF 文件大小超出服务端限制（HTTP 413）。';
  if (status === 429) return '后台解析队列已满或并发请求过多，请稍后重试（HTTP 429）。';
  if (status === 502 || status === 503 || status === 504) {
    return `本地 PDF 解析服务不可用或代理异常（HTTP ${status}），请确认 start_pdf_service.ps1 正在运行。`;
  }
  return `PDF 上传或解析请求失败（HTTP ${status}）。`;
}

function MemoryCard({ memory, onOpen }: { memory: Memory; onOpen: () => void }) {
  const current = memory.versions[0]!;
  return <button className="memory-result" onClick={onOpen}>
    <div className="result-heading"><span className="topic-pill">{memory.topic}</span><span className={`status-pill ${memory.status === '待复核' ? 'review' : ''}`}>{memory.status}</span></div>
    <h3>{memory.title}</h3><p>{current.body}</p>
    <div className="result-footer"><span>{memory.id} / v{current.version}</span><span>{memory.period}</span><span>{current.sourceIds.length} 处证据 <b>↗</b></span></div>
  </button>;
}

function App() {
  const [page, setPage] = useState<Page>('企业画像');
  const [topic, setTopic] = useState('全部主题');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [hasSearched, setHasSearched] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [selected, setSelected] = useState<Memory | null>(null);
  const [versionIndex, setVersionIndex] = useState(0);
  const [activeChangeId, setActiveChangeId] = useState(changes[0]!.id);
  const [sourceId, setSourceId] = useState(sources[0]!.id);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [sourceQuery, setSourceQuery] = useState('');
  const [preview, setPreview] = useState<{
    name: string;
    text: string;
    origin?: 'local' | 'reused' | 'converted' | 'needs_review';
    savedPath?: string | undefined;
    meta?: string | undefined;
  } | null>(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [uploadCompanyId, setUploadCompanyId] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const dialogRef = useRef<HTMLElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);

  const filtered = searchDemo(search, topic, verifiedOnly);
  const change = changes.find((item) => item.id === activeChangeId)!;
  const current = change.versions[0]!;
  const previous = change.versions[1]!;
  const activeSource = sources.find((item) => item.id === sourceId)!;
  const visibleSources = sources.filter((source) => `${source.title}${source.kind}`.includes(sourceQuery));
  const viewedVersion = selected?.versions[versionIndex];

  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [page]);
  useEffect(() => () => {
    requestIdRef.current += 1;
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const downloadMarkdownText = (filename: string, text: string) => {
    const base = filename.replace(/\.pdf$/i, '') + '.md';
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = base; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleFileUpload = async (file: File) => {
    if (pdfUploading) {
      setNotice('已有 PDF 正在解析中，请等待当前任务完成。');
      return;
    }
    if (/\.(md|txt)$/i.test(file.name)) {
      if (file.size > 1024 * 1024) {
        setNotice('请选择不超过 1 MB 的 .txt 或 .md 文件。');
        return;
      }
      try {
        setPreview({ name: file.name, text: await file.text(), origin: 'local' });
      } catch {
        setNotice('文件读取失败，请重新选择。');
      }
      return;
    }

    if (!/\.pdf$/i.test(file.name)) {
      setNotice('仅支持上传 .pdf 文件（自动解析/查重）或不超过 1 MB 的 .txt / .md 文件。');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setNotice('PDF 文件大小不能超过 100 MB。');
      return;
    }

    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestIdRef.current;

    setPdfUploading(true);
    setNotice(`正在校验 ${file.name} 是否已存在于数据集...`);

    try {
      const form = new FormData();
      form.append('file', file);
      if (uploadCompanyId) {
        form.append('company_id', uploadCompanyId);
      }
      const { res, data } = await fetchJsonWithTimeout(
        '/api/pdf/upload',
        { method: 'POST', body: form },
        PDF_POLL_CONFIG.uploadTimeoutMs,
        controller.signal,
      );
      if (reqId !== requestIdRef.current) return;

      if (!res.ok) {
        const detail = typeof data?.detail === 'string' ? data.detail : undefined;
        setNotice(formatHttpError(res.status, detail));
        setPdfUploading(false);
        return;
      }
      if (!data) {
        setNotice(`本地 PDF 服务返回了非 JSON 响应（HTTP ${res.status}），请检查代理或服务端状态。`);
        setPdfUploading(false);
        return;
      }

      if (data.cache_hit || data.status === 'reused') {
        setPreview({
          name: String(data.source_pdf_name || file.name),
          text: String(data.markdown || ''),
          origin: 'reused',
          savedPath: typeof data.markdown_rel_path === 'string' ? data.markdown_rel_path : undefined,
          meta: `${data.company_id} · ${data.pages} 页 · ${data.tier}/${data.ocr_mode}`,
        });
        setNotice(String(data.message || '命中已有数据集，直接复用对应 Markdown（未重复解析）。'));
        setPdfUploading(false);
        return;
      }

      const jobId = typeof data.job_id === 'string' ? data.job_id.trim() : '';
      if (!jobId) {
        setNotice('服务端返回的任务编号缺失，已停止轮询。');
        setPdfUploading(false);
        return;
      }
      setNotice(String(data.message || '数据集未命中，正在后台自动解析 PDF 为 Markdown...'));
      const startedAt = Date.now();
      let currentInterval = PDF_POLL_CONFIG.intervalMs;

      const pollJob = async () => {
        if (reqId !== requestIdRef.current || controller.signal.aborted) return;
        const remainingMs = PDF_POLL_CONFIG.maxWaitMs - (Date.now() - startedAt);
        if (remainingMs <= 0) {
          setNotice('PDF 后台解析轮询超时，请稍后检查服务端状态或重新上传。');
          setPdfUploading(false);
          return;
        }
        const reqTimeout = Math.max(1, Math.min(PDF_POLL_CONFIG.pollRequestTimeoutMs, remainingMs));
        try {
          const { res: jr, data: job } = await fetchJsonWithTimeout(
            `/api/pdf/jobs/${encodeURIComponent(jobId)}`,
            { method: 'GET' },
            reqTimeout,
            controller.signal,
          );
          if (reqId !== requestIdRef.current) return;

          if (!jr.ok) {
            const detail = typeof job?.detail === 'string' ? job.detail : undefined;
            setNotice(formatHttpError(jr.status, detail));
            setPdfUploading(false);
            return;
          }
          if (!job || typeof job.status !== 'string') {
            setNotice('查询解析进度返回了无效响应，已停止轮询。');
            setPdfUploading(false);
            return;
          }

          if ((job.status === 'completed' || job.status === 'needs_review') && job.result && typeof job.result === 'object') {
            const r = job.result as Record<string, unknown>;
            const origin = job.status === 'needs_review' ? 'needs_review' : (r.cache_hit ? 'reused' : 'converted');
            const savedPath = typeof r.markdown_rel_path === 'string' ? r.markdown_rel_path : undefined;
            let mdText = typeof r.markdown === 'string' ? r.markdown : '';
            if (!mdText && savedPath) {
              const { res: mdRes, data: mdData } = await fetchJsonWithTimeout(
                `/api/pdf/markdown?path=${encodeURIComponent(savedPath)}`,
                { method: 'GET' },
                PDF_POLL_CONFIG.markdownTimeoutMs,
                controller.signal,
              );
              if (reqId !== requestIdRef.current) return;
              if (!mdRes.ok || !mdData || typeof mdData.markdown !== 'string') {
                const detail = typeof mdData?.detail === 'string' ? mdData.detail : undefined;
                setNotice(formatHttpError(mdRes.status, detail));
                setPdfUploading(false);
                return;
              }
              mdText = mdData.markdown;
            }
            setPreview({
              name: String(r.source_pdf_name || file.name),
              text: mdText,
              origin,
              savedPath,
              meta: `${r.company_id} · ${r.pages} 页 · ${r.tier}/${r.ocr_mode}`,
            });
            setNotice(String(r.message || job.message || (origin === 'needs_review' ? 'PDF 解析完成，但存在待人工复核项。' : 'PDF 自动解析完成并已保存为 Markdown。')));
            setPdfUploading(false);
            return;
          }
          if (job.status === 'failed' || job.status === 'timeout') {
            setNotice(String(job.message || job.error || (job.status === 'timeout' ? 'PDF 后台解析超时。' : 'PDF 自动解析失败。')));
            setPdfUploading(false);
            return;
          }
          if (job.status !== 'queued' && job.status !== 'processing') {
            setNotice(`收到未知的后台任务状态（${job.status}），已停止轮询。`);
            setPdfUploading(false);
            return;
          }

          setNotice(String(job.message || '正在后台自动解析 PDF...'));
          pollRef.current = window.setTimeout(pollJob, currentInterval);
          currentInterval = Math.min(Math.round(currentInterval * 1.25), PDF_POLL_CONFIG.maxIntervalMs);
        } catch (err) {
          if (reqId !== requestIdRef.current || controller.signal.aborted) {
            return;
          }
          if (err instanceof RequestTimeoutError) {
            setNotice('查询 PDF 解析进度单次请求超时，请检查本地 PDF 服务状态后重试。');
            setPdfUploading(false);
            return;
          }
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          setNotice('轮询解析进度时连接中断，请确认本地 PDF 解析服务仍在运行。');
          setPdfUploading(false);
        }
      };

      pollRef.current = window.setTimeout(pollJob, PDF_POLL_CONFIG.initialMs);
    } catch (err) {
      if (reqId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }
      if (err instanceof RequestTimeoutError) {
        setNotice('上传 PDF 请求超时，请检查本地 PDF 服务状态后重试。');
        setPdfUploading(false);
        return;
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setNotice('无法连接本地 PDF 自动解析服务（http://127.0.0.1:8765）。请先在 pdf_preprocessing 目录运行 .\\start_pdf_service.ps1。');
      setPdfUploading(false);
    }
  };

  const navigate = (target: Page) => { setPage(target); setNotice(''); };
  const openMemory = (memory: Memory) => { setVersionIndex(0); setSelected(memory); };
  const openSource = (source: Source, sourceAnchor: string | null = null) => {
    setSourceId(source.id); setAnchor(sourceAnchor); setSourceQuery(''); setSelected(null); navigate('来源档案');
  };
  const runSearch = (value: string) => {
    setQuery(value); setSearch(value.trim()); setHasSearched(true); navigate('记忆检索');
  };
  const runGlobalSearch = (value: string) => {
    setTopic('全部主题'); setVerifiedOnly(false); runSearch(value);
  };

  useEffect(() => {
    if (!selected) return;
    lastFocus.current = document.activeElement as HTMLElement;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    return () => { document.body.style.overflow = priorOverflow; lastFocus.current?.focus(); };
  }, [selected]);

  const downloadProfile = () => {
    const content = ['# 澜虎机器人 · 演示企业画像', '> 虚构案例。基于前端演示数据生成，不代表真实企业信息。',
      ...topics.map((item) => {
        const memory = memories.find((entry) => entry.topic === item);
        return `## ${item}\n${memory ? `${memory.versions[0]!.body}\n\n${memory.id} / v${memory.versions[0]!.version} · ${memory.status}\n来源锚点：${memory.versions[0]!.sourceIds.join('、')}` : '暂无足够资料'}`;
      }), '## 演示来源', ...sources.map((source) => `### ${source.id} · ${source.title}\n${source.sections.map((section) => `${section.anchor} · ${section.title}\n${section.text}`).join('\n\n')}`),
    ].join('\n\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = '澜虎机器人-演示企业画像.md'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); setNotice('演示画像已导出，包含记忆版本和来源锚点。');
  };

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">✳</div><div><b>Northstar</b><small>企业记忆系统</small></div></div>
      <div className="workspace-label">WORKSPACE</div><div className="company-switch"><span className="company-avatar">澜</span><span><b>澜虎机器人</b><small>虚构企业 · 演示空间</small></span></div>
      <div className="nav-caption">工作台</div><nav aria-label="工作台导航">{pages.map((item, i) => <button key={item} className={`nav-item ${page === item ? 'active' : ''}`} aria-current={page === item ? 'page' : undefined} aria-label={item} onClick={() => navigate(item)}><span className="nav-symbol" aria-hidden="true">{['▦', '⌕', '◷', '▤'][i]}</span><span className="nav-label">{item}</span>{item === '更新对比' && <i className="nav-count">{changes.length}</i>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-note"><span>✧</span><b>让企业认知持续生长</b><small>记忆有来源，变化有脉络。</small></div><div className="user-row"><span className="user-avatar">研</span><span><b>企业研究员</b><small>本地演示工作台</small></span></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="crumb">企业空间 <span>/</span><b>{page}</b></div><div className="top-actions"><span className="demo-badge"><i/>虚构案例</span><button className="top-icon" aria-label="打开更新对比" onClick={() => navigate('更新对比')}>◷</button><span className="top-avatar">研</span></div></header>
      <div className="content-wrap">
        <div className="demo-banner"><span>✧</span><div><b>交互演示</b><small>虚构资料与预设版本 · 本地关键词匹配，尚未接入模型与正式记忆库</small></div><button onClick={() => navigate('来源档案')}>查看演示资料 ↗</button></div>
        <div className="page-heading"><div><div className="eyebrow">COMPANY INTELLIGENCE · 企业认知</div><h1>{page === '企业画像' ? '企业认知工作台' : page}</h1><p>{({ 企业画像: '从零散资料，到可复用、可追溯的企业认知。', 记忆检索: '围绕问题寻找主题记忆，保留来源、版本与信息缺口。', 更新对比: '每一次认知演进，都保留变化前后的完整脉络。', 来源档案: '沿着证据锚点，回到每条记忆的原始依据。' })[page]}</p></div><button className="outline-button" onClick={downloadProfile}>↓ <span>导出演示画像</span></button></div>
        {notice && <div className="action-notice" role="status">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></div>}

        {page === '企业画像' && <>
          <section className="hero-card"><div className="hero-orb orb-one"/><div className="hero-orb orb-two"/><div className="hero-content"><div className="hero-company"><div className="hero-avatar">澜</div><div><div className="hero-name"><h2>澜虎机器人</h2><span>虚构案例</span></div><div className="company-meta">工业自动化 <i/> 智能装备 <i/> 案例截至 2026.03</div></div></div><p className="hero-summary">以工业机器人为核心，提供智能制造解决方案的装备企业。</p><div className="hero-tags"><span><i className="green-dot"/>主题认知可追溯</span><span>▤ {memories.length} 条主题记忆</span><span>▧ {anchors.size} 处当前证据</span></div></div><div className="coverage"><div className="ring" style={{ background: `conic-gradient(#9ad4ad ${coverage}%, #43665b 0)` }}><div><b>{coverage}<span>%</span></b><small>核心主题覆盖</small></div></div><b>核心主题已有材料</b><small>{coveredCore} / {coreTopics.length} 个 P0 主题<br/>覆盖不等于核验准确率</small></div><div className="hero-footer"><span><i className="green-dot"/>预设案例</span><span>最近变化 <b>新增新能源装备应用场景</b></span><button onClick={() => navigate('更新对比')}>查看变化 ↗</button></div></section>
          <div className="stat-grid">{[['主题记忆', memories.length, '来自明确标记的虚构资料'], ['来源档案', sources.length, '保留章节与证据锚点'], ['历史快照', memories.reduce((sum, item) => sum + item.versions.length, 0), '当前及历史版本均可查看'], ['待补充主题', topics.length - new Set(memories.map((item) => item.topic)).size, '资料不足时明确保留未知']].map(([label, value, text]) => <div className="stat-card" key={label}><span>{label}</span><b>{value}</b><small>{text}</small></div>)}</div>
          <div className="main-grid"><section className="panel profile-panel"><div className="section-head"><div><div className="section-kicker">COMPANY PROFILE</div><h3>主题画像</h3><p>一条主题记忆，沉淀一个可独立更新的认知</p></div><button className="link-button" onClick={() => { setTopic('全部主题'); setSearch(''); }}>查看全部 ↗</button></div><div className="profile-layout"><div className="topic-list">{['全部主题', ...topics].map((item, index) => <button className={`topic-row ${topic === item ? 'chosen' : ''}`} key={item} onClick={() => setTopic(item)}><span className="topic-num">{String(index).padStart(2, '0')}</span><span>{item}</span>{memories.some((memory) => memory.topic === item) && <b className="check">✓</b>}</button>)}</div><div className="profile-memories">{memories.filter((memory) => topic === '全部主题' || topic === memory.topic).map((memory) => <MemoryCard key={memory.id} memory={memory} onOpen={() => openMemory(memory)}/>)}{topic !== '全部主题' && !memories.some((memory) => memory.topic === topic) && <div className="empty-state"><b>暂无足够资料</b><span>当前案例尚未形成“{topic}”记忆。</span><button onClick={() => navigate('来源档案')}>查看现有来源 ↗</button></div>}</div></div></section>
            <div className="right-column"><div className="panel ask-panel"><div className="ask-title"><span>✧</span><div><div className="section-kicker">ASK THE MEMORY</div><h3>从一个问题开始</h3></div></div><p>全局快捷检索，不沿用检索页的筛选条件。</p><form className="search-box" onSubmit={(event) => { event.preventDefault(); runGlobalSearch(query); }}><input aria-label="画像快捷检索" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="公司如何盈利？"/><button aria-label="开始快捷检索">↗</button></form><div className="suggestions"><button onClick={() => runGlobalSearch('公司如何盈利？')}>如何盈利？</button><button onClick={() => runGlobalSearch('核心产品有哪些？')}>核心产品</button></div></div>
              <div className="panel timeline-panel"><div className="section-kicker">MEMORY TIMELINE</div><h3>认知演进</h3><div className="timeline">{changes.map((memory) => <div className="timeline-item" key={memory.id}><i className="current"/><div><small>{memory.versions[0]!.date}</small><strong>{memory.topic} · v{memory.versions[0]!.version}</strong><span>{memory.versions[0]!.reason}</span><button className="link-button" onClick={() => { setActiveChangeId(memory.id); navigate('更新对比'); }}>查看对比 ↗</button></div></div>)}</div></div>
              <div className="panel info-panel"><span className="section-kicker">RESEARCH PRINCIPLES</span><h3>知道什么，也知道不知道什么</h3><p>计划保留归属，观点标明来源；缺少材料的主题保持未知。覆盖率仅反映主题是否有记忆。</p><span className="status-pill review">行业定位 · 有公司自述，待复核</span></div>
            </div></div>
        </>}

        {page === '记忆检索' && <>
          <section className="panel retrieval-form"><div className="section-kicker">READ RETRIEVAL · 场景预览</div><h2>从企业长期记忆中寻找依据</h2><form className="large-search" onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); setHasSearched(true); }}><span>⌕</span><input aria-label="检索问题" placeholder="公司如何盈利？核心产品有哪些？" value={query} onChange={(event) => setQuery(event.target.value)}/><button className="primary-button">检索记忆 ↗</button></form><div className="suggestions">{['公司如何盈利？', '核心产品有哪些？', '谁控制这家公司？', '公司的竞争优势是什么？'].map((example) => <button key={example} onClick={() => runSearch(example)}>{example}</button>)}</div><div className="retrieval-filters"><label>限定主题 <select aria-label="限定主题" value={topic} onChange={(event) => setTopic(event.target.value)}>{['全部主题', ...topics].map((item) => <option key={item}>{item}</option>)}</select></label><label><input type="checkbox" checked={verifiedOnly} onChange={(event) => setVerifiedOnly(event.target.checked)}/>仅查看案例中已核验的记忆</label><button className="link-button" onClick={() => { setTopic('全部主题'); setVerifiedOnly(false); setSearch(''); setQuery(''); setHasSearched(false); }}>重置</button></div></section>
          <div className="retrieval-layout"><section><div className="results-heading"><h3>{hasSearched ? `“${search || '全部记忆'}”` : '浏览主题记忆'}</h3><span>{filtered.length} 条 · 演示关键词匹配</span></div><div className="result-stack">{filtered.map((memory) => <MemoryCard key={memory.id} memory={memory} onOpen={() => openMemory(memory)}/>)}{!filtered.length && <div className="panel empty-state"><b>当前条件下没有匹配记忆</b><span>明确的主题与核验条件已保留。</span><span>可更换问题，或在来源档案查看原始资料。</span><button onClick={() => navigate('来源档案')}>前往来源档案 ↗</button></div>}</div></section><aside className="panel context-panel"><div className="section-kicker">CONTEXT PREVIEW</div><h3>可交给 Agent 的记忆上下文</h3><p className="context-note">由命中正文整理的演示上下文，不是模型生成的回答。</p>{filtered.length ? filtered.map((memory) => <div className="context-entry" key={memory.id}><b>[{memory.id} / v{memory.versions[0]!.version}]</b><span>{memory.status} · {memory.period}</span><p>{memory.versions[0]!.body}</p><button onClick={() => openMemory(memory)}>查看证据 ↗</button></div>) : <div className="context-entry"><p>没有足够信息。暂不构造企业事实。</p></div>}<div className="context-foot">保留版本与证据引用，便于核对回答依据。</div></aside></div>
        </>}

        {page === '更新对比' && <div className="change-layout"><aside className="panel change-list"><div className="section-kicker">PRESET CHANGES</div><h3>预设更新记录</h3><p>查看新增资料如何补充原有认知</p>{changes.map((memory) => <button key={memory.id} className={activeChangeId === memory.id ? 'is-selected' : ''} onClick={() => setActiveChangeId(memory.id)}><small>{memory.versions[0]!.date} · v{memory.versions[0]!.version}</small><b>{memory.topic}</b><span>{memory.versions[0]!.reason}</span></button>)}</aside><section className="panel change-detail"><div className="section-kicker">KNOWLEDGE EVOLUTION</div><h2>{change.title}</h2><div className="change-card"><i>补充认知 · 预设案例</i><p>{current.reason}</p></div><div className="compare-grid"><article><div className="compare-top"><b>变更前</b><span>v{previous.version} · {previous.date}</span></div><p>{previous.body}</p><small>来源锚点：{previous.sourceIds.join('、')}</small></article><article className="new-version"><div className="compare-top"><b>变更后</b><span>v{current.version} · {current.date}</span></div><p>{current.body}</p><small>来源锚点：{current.sourceIds.join('、')}</small></article></div><div className="change-summary"><b>变化要点</b><p>{change.id === 'MEM-001' ? <>保留汽车零部件、3C 电子业务描述，新增 <mark>新能源装备</mark> 应用场景。</> : <>新增 <mark>备件与运维</mark> 的公司主张，并明确没有足够材料说明收入贡献。</>}</p></div><div className="drawer-section-head"><b>本次依据</b><button className="link-button" onClick={() => openMemory(change)}>查看全部历史快照 ↗</button></div>{current.sourceIds.map((id) => { const evidence = sourceFor(id)!; return <button key={id} className="evidence-row" onClick={() => openSource(evidence.source, id)}><i className="source-type report">{evidence.source.kind}</i><span><b>{evidence.source.title}</b><small>{id} · {evidence.section.title}</small></span><em>↗</em></button>; })}<div className="scenario-note">本页展示预设版本变化，不执行提取或更新决策。正式决策模块由协作者实现。</div></section></div>}

        {page === '来源档案' && <>
          <section className="panel archive-toolbar"><div><div className="section-kicker">EVIDENCE LIBRARY</div><h3>{sources.length} 份虚构演示材料</h3></div><input aria-label="筛选来源" placeholder="搜索资料名称或类型" value={sourceQuery} onChange={(event) => setSourceQuery(event.target.value)}/><select aria-label="PDF 归属企业" disabled={pdfUploading} value={uploadCompanyId} onChange={(event) => setUploadCompanyId(event.target.value)}>{UPLOAD_COMPANY_OPTIONS.map((opt) => <option key={opt.value || 'unassigned'} value={opt.value}>{opt.label}</option>)}</select><button className="outline-button" disabled={pdfUploading} onClick={() => fileRef.current?.click()}>{pdfUploading ? '⏳ 解析中...' : '＋ 上传 PDF / 预览文本'}</button><input ref={fileRef} className="visually-hidden" type="file" accept=".pdf,.txt,.md" disabled={pdfUploading} aria-label="上传 PDF 或本地文本" onChange={async (event) => { const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; await handleFileUpload(file); }}/></section>
          {preview && <section className="panel local-preview"><div className="drawer-section-head"><b>{preview.origin === 'reused' ? '命中数据集（直接复用）' : preview.origin === 'needs_review' ? '已解析（待人工复核）' : preview.origin === 'converted' ? '已自动解析并保存' : '本地预览'} · {preview.name}</b><div>{preview.origin !== 'local' && <button className="link-button" onClick={() => downloadMarkdownText(preview.name, preview.text)}>↓ 下载 Markdown</button>}{' '}<button className="link-button" onClick={() => setPreview(null)}>关闭预览 ×</button></div></div><p>{preview.origin === 'reused' ? `数据集已存在对应 Markdown（未重复解析，仅本地预处理预览，未写入正式记忆库）${preview.meta ? ` · ${preview.meta}` : ''}${preview.savedPath ? ` · 路径：${preview.savedPath}` : ''}` : preview.origin === 'needs_review' ? `新 PDF 解析已完成但存在待人工复核项（仅本地预处理预览，未写入正式记忆库）${preview.meta ? ` · ${preview.meta}` : ''}${preview.savedPath ? ` · 路径：${preview.savedPath}` : ''}` : preview.origin === 'converted' ? `新 PDF 已自动完成本地预处理与保存（未写入正式记忆库）${preview.meta ? ` · ${preview.meta}` : ''}${preview.savedPath ? ` · 路径：${preview.savedPath}` : ''}` : '文件只在当前浏览器内显示，尚未导入或解析，不会产生正式记忆。'}</p><pre>{preview.text || '（文件内容为空）'}</pre></section>}
          <div className="archive-layout"><aside className="source-list">{visibleSources.map((source) => <button className={`panel source-item ${sourceId === source.id ? 'is-selected' : ''}`} key={source.id} onClick={() => { setSourceId(source.id); setAnchor(null); }}><div className="source-item-heading"><i className="source-type report">{source.kind}</i><span>{source.id}</span></div><h3>{source.title}</h3><p>{source.date} · {source.sections.length} 个证据片段</p><small>synthetic · 虚构演示材料</small></button>)}{!visibleSources.length && <div className="panel empty-state"><b>没有匹配的来源</b><button onClick={() => setSourceQuery('')}>清除筛选</button></div>}</aside><section className="panel source-reader"><div className="section-kicker">SYNTHETIC DOCUMENT · {activeSource.id}</div><h2>{activeSource.title}</h2><p className="source-reader-meta">案例披露时间 {activeSource.date} · 片段保留独立定位锚点</p><div className="source-warning">以下为人工编写的虚构证据片段，用于演示来源回溯，不对应真实原件。</div>{activeSource.sections.map((section) => <article key={section.anchor} className={`evidence-section ${anchor === section.anchor ? 'highlighted' : ''}`}><div><span>{section.anchor}</span><h3>{section.title}</h3></div><blockquote>{section.text}</blockquote><div className="source-linked">引用此片段的当前记忆 {memories.filter((memory) => memory.versions[0]!.sourceIds.includes(section.anchor)).map((memory) => <button key={memory.id} onClick={() => openMemory(memory)}>{memory.topic} ↗</button>)}{!memories.some((memory) => memory.versions[0]!.sourceIds.includes(section.anchor)) && <span>当前无引用，可用于历史回溯</span>}</div></article>)}</section></div>
        </>}
        <footer className="page-footer"><span>Northstar · 企业长期记忆系统</span><span>虚构案例 · 演示资料不代表真实企业信息</span></footer>
      </div>
    </main>

    {selected && viewedVersion && <div className="backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}><aside className="drawer" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="memory-title" tabIndex={-1} onKeyDown={(event) => {
      if (event.key === 'Escape') setSelected(null);
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button, a[href], select, input, [tabindex="0"]') ?? []);
        const first = controls[0]; const last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}><header><div><small>{selected.id} · MEMORY DETAIL</small><h3 id="memory-title">{selected.title}</h3></div><button aria-label="关闭记忆详情" onClick={() => setSelected(null)}>×</button></header><div className="drawer-content"><div className="drawer-pills"><span>{selected.topic}</span><i>{versionIndex === 0 ? selected.status : '历史版本 · 核验状态未记录'}</i></div><p className="drawer-body-copy">{viewedVersion.body}</p><div className="meta-cards"><div><small>查看版本</small><b>v{viewedVersion.version}{versionIndex > 0 ? ' · 历史' : ' · 当前'}</b></div><div><small>发布时间</small><b>{viewedVersion.date}</b></div><div><small>数据性质</small><b>虚构案例</b></div></div><div className="drawer-section"><div className="drawer-section-head"><b>这个版本的来源证据</b><small>{viewedVersion.sourceIds.length} 处引用</small></div>{viewedVersion.sourceIds.map((id) => { const evidence = sourceFor(id)!; return <button className="evidence-row" key={id} onClick={() => openSource(evidence.source, id)}><i className="source-type report">{evidence.source.kind}</i><span><b>{evidence.source.title}</b><small>{id} · {evidence.section.title}</small></span><em>↗</em></button>; })}</div><div className="drawer-section"><div className="drawer-section-head"><b>版本历史</b><small>点击查看对应正文与证据</small></div>{selected.versions.map((version, i) => <button className={`history-button ${i === versionIndex ? 'is-selected' : ''}`} key={version.version} onClick={() => setVersionIndex(i)}><b>v{version.version}{i === 0 ? ' · 当前' : ' · 历史'}</b><small>{version.date}</small><p>{version.reason}</p></button>)}</div></div><div className="drawer-footer"><span>演示快照 · 可查看各版本依据</span>{selected.versions.length > 1 && <button onClick={() => { setActiveChangeId(selected.id); setSelected(null); navigate('更新对比'); }}>对比版本 ↗</button>}</div></aside></div>}
  </div>;
}

export default App;
