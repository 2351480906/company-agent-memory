// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeftSessionSidebar } from '../../web/src/components/LeftSessionSidebar.js';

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
});
