import { useMemo, useState } from 'react';
import type { CompanyCardSummaryView } from '../../services/memory-client.js';
import type { MemoryCategory } from '../../services/taxonomy.js';
import {
  computeCompanyCoverageMatrix,
  type CompanyMatrixRow,
  type MatrixCategoryCell,
} from '../../services/viz-metrics.js';
import { ChevronDownIcon, ChevronUpIcon } from '../Icons.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

function getHeatLevel(coveragePct: number, coveredTopics: number): 0 | 1 | 2 | 3 | 4 {
  if (coveredTopics === 0 || coveragePct <= 0) return 0;
  if (coveragePct < 25) return 1;
  if (coveragePct < 50) return 2;
  if (coveragePct < 75) return 3;
  return 4;
}

/**
 * Level 1 Multi-Company Directory: "企业 × 五类主题覆盖热力矩阵" (Swiss Heatmap Grid).
 * Uses W3C ARIA grid semantics (role="grid" / "rowheader" / "gridcell") with pure Navy
 * intensity encoding, corner micro-dots for disputes/risks, Rice-Paper hover popover,
 * and single-click deep drill-down into a specific company + category.
 */
export function CompanyCoverageMatrix({
  companyCards,
  onSelectCompany,
  onSelectCompanyCategory,
}: {
  companyCards: readonly CompanyCardSummaryView[];
  onSelectCompany: (companyId: string) => void;
  onSelectCompanyCategory: (companyId: string, category: MemoryCategory) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);

  const matrix = useMemo(() => computeCompanyCoverageMatrix(companyCards), [companyCards]);

  if (matrix.rows.length === 0) return null;

  const avgCorePct = Math.round(
    matrix.rows.reduce((sum, r) => sum + r.corePct, 0) / Math.max(1, matrix.rows.length),
  );
  const alertCompanies = matrix.rows.filter(
    (r) => r.disputedCount > 0 || r.riskCount > 0 || r.dataIncomplete,
  ).length;

  const showCellPopover = (
    el: HTMLElement,
    row: CompanyMatrixRow,
    cell: MatrixCategoryCell,
  ) => {
    const badges: VizPopoverBadge[] = [
      { label: `有效 ${cell.activeCount} 条`, tone: 'navy' },
    ];
    if (cell.disputedCount > 0) {
      badges.push({ label: `争议 ${cell.disputedCount}`, tone: 'disputed' });
    }
    if (cell.riskCount > 0) {
      badges.push({ label: `风险 ${cell.riskCount}`, tone: 'risk' });
    }

    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${row.companyName} · ${cell.label}`,
      title:
        cell.coveredTopics > 0
          ? `已覆盖 ${cell.coveredTopics}/${cell.totalTopics} 主题（${cell.coveragePct}%）`
          : `暂未沉淀（0/${cell.totalTopics}）`,
      badges,
      summary:
        cell.coveredTopics > 0
          ? `当前沉淀 ${cell.activeCount} 条有效记忆；点击色块直接定位至该企业的「${cell.shortLabel}」分类视图。`
          : `该企业在「${cell.label}」维度尚无有效记忆记录，可在对话或上传文档后持续补全。`,
      hint: `点击进入「${row.companyName} · ${cell.shortLabel}」`,
    });
  };

  const showRowPopover = (el: HTMLElement, row: CompanyMatrixRow) => {
    const badges: VizPopoverBadge[] = [
      { label: `有效 ${row.activeCount} 条`, tone: 'navy' },
      { label: `P0 ${row.coreCovered}/${row.coreTotal}`, tone: 'verified' },
    ];
    if (row.disputedCount > 0) badges.push({ label: `争议 ${row.disputedCount}`, tone: 'disputed' });
    if (row.riskCount > 0) badges.push({ label: `风险 ${row.riskCount}`, tone: 'risk' });

    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: row.sector,
      title: row.companyName,
      badges,
      summary: `核心 P0 主题覆盖率 ${row.corePct}%，当前已归档 ${row.activeCount} 条有效长期记忆。`,
      hint: `点击进入「${row.companyName}」企业记忆库`,
    });
  };

  return (
    <section
      className="panel-card viz-matrix-card"
      aria-label="多企业五类主题覆盖热力矩阵"
      onMouseLeave={() => setPopover(null)}
    >
      <div className="viz-matrix-head">
        <div className="viz-col-head">
          <span className="viz-col-title">企业 × 五类主题覆盖热力矩阵</span>
          <span className="viz-col-sub">色深代表覆盖率 · 悬浮查看概况 · 点击直达对应分类</span>
        </div>

        <div className="viz-matrix-head-right">
          {!collapsed && (
            <div className="viz-matrix-legend" aria-label="覆盖率色阶图例">
              <span className="viz-matrix-scale-label">覆盖率</span>
              <span className="viz-heat-swatch lvl-0" title="0% 空白" />
              <span className="viz-heat-swatch lvl-1" title="1%–24%" />
              <span className="viz-heat-swatch lvl-2" title="25%–49%" />
              <span className="viz-heat-swatch lvl-3" title="50%–74%" />
              <span className="viz-heat-swatch lvl-4" title="75%–100%" />
              <span className="viz-matrix-legend-sep" aria-hidden="true" />
              <span className="viz-legend-pair">
                <i className="viz-dot tone-disputed" aria-hidden="true" />
                争议
              </span>
              <span className="viz-legend-pair">
                <i className="viz-dot tone-risk" aria-hidden="true" />
                风险
              </span>
            </div>
          )}

          <button
            type="button"
            className="subtle-tool-btn viz-matrix-toggle"
            aria-expanded={!collapsed}
            onClick={() => {
              setPopover(null);
              setCollapsed((v) => !v);
            }}
          >
            <span>{collapsed ? '展开矩阵' : '收起矩阵'}</span>
            {collapsed ? <ChevronDownIcon size={12} /> : <ChevronUpIcon size={12} />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="viz-matrix-scroll">
          <table className="viz-matrix-table" role="grid" aria-label="企业五类主题覆盖矩阵表">
            <thead>
              <tr role="row">
                <th scope="col" className="viz-matrix-th-company">
                  企业
                </th>
                {matrix.categoryAverages.map((avg) => (
                  <th key={avg.category} scope="col" className="viz-matrix-th-cat">
                    <span>{avg.shortLabel}</span>
                    <small>/{avg.totalTopics}</small>
                  </th>
                ))}
                <th scope="col" className="viz-matrix-th-p0">
                  核心 P0
                </th>
                <th scope="col" className="viz-matrix-th-alert">
                  关注
                </th>
              </tr>
            </thead>

            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.companyId} role="row" className="viz-matrix-tr">
                  <th
                    scope="row"
                    role="rowheader"
                    tabIndex={0}
                    className="viz-matrix-company-cell"
                    aria-label={`进入 ${row.companyName} 记忆库`}
                    onClick={() => {
                      setPopover(null);
                      onSelectCompany(row.companyId);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setPopover(null);
                        onSelectCompany(row.companyId);
                      }
                    }}
                    onMouseEnter={(e) => showRowPopover(e.currentTarget, row)}
                    onFocus={(e) => showRowPopover(e.currentTarget, row)}
                    onMouseLeave={() => setPopover(null)}
                    onBlur={() => setPopover(null)}
                  >
                    <span className="viz-matrix-company-name">{row.companyName}</span>
                    <span className="viz-matrix-company-count">{row.activeCount}条</span>
                  </th>

                  {row.cells.map((cell) => {
                    const lvl = getHeatLevel(cell.coveragePct, cell.coveredTopics);
                    const cellAria = `${row.companyName} ${cell.shortLabel} 已覆盖 ${cell.coveredTopics}/${cell.totalTopics} 主题${cell.disputedCount > 0 ? ` 含争议 ${cell.disputedCount}` : ''}${cell.riskCount > 0 ? ` 含风险 ${cell.riskCount}` : ''}`;
                    return (
                      <td
                        key={cell.category}
                        role="gridcell"
                        tabIndex={0}
                        className="viz-matrix-td"
                        aria-label={cellAria}
                        onClick={() => {
                          setPopover(null);
                          onSelectCompanyCategory(row.companyId, cell.category);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPopover(null);
                            onSelectCompanyCategory(row.companyId, cell.category);
                          }
                        }}
                        onMouseEnter={(e) => showCellPopover(e.currentTarget, row, cell)}
                        onFocus={(e) => showCellPopover(e.currentTarget, row, cell)}
                        onMouseLeave={() => setPopover(null)}
                        onBlur={() => setPopover(null)}
                      >
                        <span className={`viz-heat-cell lvl-${lvl}`}>
                          <span className="viz-heat-val">
                            {cell.coveredTopics > 0
                              ? `${cell.coveredTopics}/${cell.totalTopics}`
                              : '—'}
                          </span>
                          {(cell.disputedCount > 0 || cell.riskCount > 0) && (
                            <span className="viz-heat-corner-dots" aria-hidden="true">
                              {cell.disputedCount > 0 && <i className="viz-micro-dot is-disputed" />}
                              {cell.riskCount > 0 && <i className="viz-micro-dot is-risk" />}
                            </span>
                          )}
                        </span>
                      </td>
                    );
                  })}

                  <td className="viz-matrix-p0-cell">
                    <span className="viz-matrix-p0-num">
                      {row.coreCovered}/{row.coreTotal}
                    </span>
                    <span className="viz-matrix-p0-bar" aria-hidden="true">
                      <span style={{ width: `${row.corePct}%` }} />
                    </span>
                  </td>

                  <td className="viz-matrix-alert-cell">
                    {row.disputedCount > 0 || row.riskCount > 0 || row.dataIncomplete ? (
                      <span className="viz-matrix-alert-dots">
                        {row.disputedCount > 0 && (
                          <span className="viz-matrix-tag is-disputed">争议{row.disputedCount}</span>
                        )}
                        {row.riskCount > 0 && (
                          <span className="viz-matrix-tag is-risk">风险{row.riskCount}</span>
                        )}
                        {row.dataIncomplete && row.riskCount === 0 && (
                          <span className="viz-matrix-tag is-incomplete">待补</span>
                        )}
                      </span>
                    ) : (
                      <span className="viz-matrix-clean">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>

            <tfoot>
              <tr role="row" className="viz-matrix-tfoot-row">
                <th scope="row" className="viz-matrix-foot-label">
                  全库均覆
                </th>
                {matrix.categoryAverages.map((avg) => (
                  <td key={avg.category} className="viz-matrix-foot-cell">
                    <span className="viz-matrix-foot-pct">{avg.avgCoveragePct}%</span>
                    <span className="viz-matrix-foot-bar" aria-hidden="true">
                      <span style={{ width: `${avg.avgCoveragePct}%` }} />
                    </span>
                  </td>
                ))}
                <td className="viz-matrix-foot-cell">
                  <span className="viz-matrix-foot-pct">{avgCorePct}%</span>
                </td>
                <td className="viz-matrix-foot-cell">
                  <span className="viz-matrix-foot-alert">
                    {alertCompanies > 0 ? `${alertCompanies} 家` : '无'}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <VizHoverPopover data={popover} />
    </section>
  );
}
