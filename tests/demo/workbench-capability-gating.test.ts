// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeftSessionSidebar } from '../../web/src/components/LeftSessionSidebar.js';
import { ChatWorkspace } from '../../web/src/components/ChatWorkspace.js';
import { MemoryDetailDrawer } from '../../web/src/components/MemoryDetailDrawer.js';
import { demoMemoryClient } from '../../web/src/services/demo-memory-client.js';

describe('production workbench capability gating', () => {
  it('disables the memory library when the backend does not expose its views', () => {
    render(createElement(LeftSessionSidebar, {
      workspaceMode: 'chat', sessions: [], activeSessionId: 'session-1', companies: [],
      mobileOpen: false, librarySupported: false, onCloseMobile: vi.fn(), onNewChat: vi.fn(), onOpenLibrary: vi.fn(), onSelectSession: vi.fn(),
    }));
    const button = screen.getByRole('button', { name: /企业记忆库/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toContain('尚未提供');
  });

  it('marks local production chat as read-only and hides unsupported uploads', () => {
    render(createElement(ChatWorkspace, {
      session: { id: 'session-1', title: '新对话', updated_at: '', mentioned_company_ids: [], messages: [] },
      companies: [], panelOpen: false, pdfUploading: false, notice: '',
      attachmentsSupported: false, readOnlyResearch: true,
      onClearNotice: vi.fn(), onOpenMobileNav: vi.fn(), onTogglePanel: vi.fn(), onSendMessage: vi.fn(),
      onUploadFileFromChat: vi.fn(async () => {}), onCancelPdfUpload: vi.fn(), onOpenMemoryRecord: vi.fn(),
      onOpenMemoryVersion: vi.fn(), onFocusCaptureEvent: vi.fn(),
    }));
    expect(screen.getByRole('textbox', { name: '向企业研审 Agent 提问或输入新调研信息' }).getAttribute('placeholder')).toContain('首次提问');
    expect(screen.queryByRole('button', { name: '上传文档' })).toBeNull();
    expect(screen.queryByLabelText('在对话中上传 PDF 或本地文本')).toBeNull();
    expect(screen.getByText(/尚未绑定企业/)).toBeTruthy();
  });

  it('shows the bound enterprise and how to switch contexts in a new session', () => {
    render(createElement(ChatWorkspace, {
      session: { id: 'session-bound', title: '研究', updated_at: '', mentioned_company_ids: ['cmp-1'], messages: [] },
      companies: [{ company_id: 'cmp-1', code: 'cmp-1', name: '虚构企业', short_name: '虚构企业', sector: '', board_tag: '', summary: '', latest_cutoff_label: '', report_periods: [], as_of_presets: [] }],
      panelOpen: false, pdfUploading: false, notice: '', attachmentsSupported: false, readOnlyResearch: true,
      onClearNotice: vi.fn(), onOpenMobileNav: vi.fn(), onTogglePanel: vi.fn(), onSendMessage: vi.fn(),
      onUploadFileFromChat: vi.fn(async () => {}), onCancelPdfUpload: vi.fn(), onOpenMemoryRecord: vi.fn(),
      onOpenMemoryVersion: vi.fn(), onFocusCaptureEvent: vi.fn(),
    }));
    expect(screen.getByText(/当前对话企业：虚构企业。跨企业查询请点击“新建对话”/)).toBeTruthy();
  });

  it('shows source evidence distinctly from versioned long-term memory citations', () => {
    render(createElement(ChatWorkspace, {
      session: { id: 'session-2', title: '研究', updated_at: '', mentioned_company_ids: [], messages: [{
        id: 'assistant-1', role: 'assistant', timestamp: '', text: '原始资料记载该事项[C1]。',
        answer_kind: 'source_evidence', result_status: 'PARTIAL', retrieval_status: 'NO_MATCH',
        citations: [{ citation_id: 'C1', source_kind: 'source_evidence', anchor: 'C1', source_id: 'doc/chunk', source_title: 'annual.md', segment_title: '第 1 页', excerpt: '原文', company_id: 'cmp-1', source_ref: { kind: 'document_chunk', document_id: 'doc-1', chunk_id: 'chunk-1' } }],
      }] },
      companies: [{ company_id: 'cmp-1', code: 'cmp-1', name: '虚构企业', short_name: '虚构企业', sector: '', board_tag: '', summary: '', latest_cutoff_label: '', report_periods: [], as_of_presets: [] }],
      panelOpen: false, pdfUploading: false, notice: '', attachmentsSupported: false, readOnlyResearch: true,
      onClearNotice: vi.fn(), onOpenMobileNav: vi.fn(), onTogglePanel: vi.fn(), onSendMessage: vi.fn(),
      onUploadFileFromChat: vi.fn(async () => {}), onCancelPdfUpload: vi.fn(), onOpenMemoryRecord: vi.fn(),
      onOpenMemoryVersion: vi.fn(), onFocusCaptureEvent: vi.fn(),
    }));
    expect(screen.getByText('原始资料证据（非长期记忆）')).toBeTruthy();
    expect(screen.getByText(/虚构企业 · C1 · 原始资料证据 · doc-1\/chunk-1/)).toBeTruthy();
    expect(screen.getByText('部分结果')).toBeTruthy();
  });

  it('hides Memory editing in the production read-only drawer', () => {
    const record = demoMemoryClient.getMemoryRecord('COMP-XUYANG', 'MEM-007', null)!;
    render(createElement(MemoryDetailDrawer, {
      companyId: record.company_id, record, versionIndex: 0, asOf: null, readOnly: true,
      resolveAnchor: () => undefined, onSelectVersion: vi.fn(), onClose: vi.fn(), onOpenAnchor: vi.fn(),
      onCompareEvents: vi.fn(), onSaveEdit: vi.fn(),
    }));
    expect(screen.queryByRole('button', { name: /修订 \/ 核验/ })).toBeNull();
  });
});
