import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderFormattedAssistantText } from '../../web/src/components/ChatWorkspace.js';

describe('assistant Markdown', () => {
  it('renders headings, emphasis, lists and tables without interpreting raw HTML', () => {
    const html = renderToStaticMarkup(renderFormattedAssistantText('# 标题\n\n**重点**\n\n- 一项\n- 二项\n\n| 项目 | 数值 |\n| --- | --- |\n| 营收 | 2.88 |\n\n<script>alert(1)</script>'));
    expect(html).toContain('<h1>标题</h1>');
    expect(html).toContain('<strong>重点</strong>');
    expect(html).toContain('<li>一项</li>');
    expect(html).toContain('<table>');
    expect(html).not.toContain('<script>');
  });
  it('keeps status labels styled', () => {
    expect(renderToStaticMarkup(renderFormattedAssistantText('关注 [风险]'))).toContain('tone-risk');
  });
});
