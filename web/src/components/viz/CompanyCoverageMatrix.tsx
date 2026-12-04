import { useId, useMemo, useRef, useState } from 'react';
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
 * - Uses W3C ARIA grid semantics (role="grid" / "rowheader" / "gridcell") + aria-describedby tooltips.
 * - Excludes data_incomplete companies from footer average denominators so PARTIAL data never skews formal averages.
 * - Displays data_incomplete badges independently of risk counts.
 */
export function CompanyCoverageMatrix({
  companyCards,
  hoveredCompanyId = null,
  onHoverCompany,
  onSelectCompany,
  onSelectCompanyCategory,
}: {
  companyCards: readonly CompanyCardSummaryView[];
  hoveredCompanyId?: string | null | undefined;
  onHoverCompany?: ((companyId: string | null) => void) | undefined;
  onSelectCompany: (companyId: string) => void;
  onSelectCompanyCategory: (companyId: string, category: MemoryCategory) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [activeTargetKey, setActiveTargetKey] = useState<string | null>(null);
  const [focusedCoord, setFocusedCoord] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const cellRefs = useRef<Map<string, HTMLElement>>(new Map());
  const tooltipId = useId();

  const matrix = useMemo(() => computeCompanyCoverageMatrix(companyCards), [companyCards]);

  if (matrix.rows.length === 0) return null;

  const rowCount = matrix.rows.length;
  // Cover ALL visible columns in every grid row: company rowheader + 5 categories + P0 coverage + alert column
  const colCount = 1 + (matrix.rows[0]?.cells.length ?? 0) + 2;

  const registerGridCell = (rowIdx: number, colIdx: number) => (el: HTMLElement | null) => {
    const key = `${rowIdx}:${colIdx}`;
    if (el) cellRefs.current.set(key, el);
    else cellRefs.current.delete(key);
  };

  const focusGridCell = (rowIdx: number, colIdx: number) => {
    const clampedRow = Math.max(0, Math.min(rowCount - 1, rowIdx));
    const clampedCol = Math.max(0, Math.min(colCount - 1, colIdx));
    setFocusedCoord({ row: clampedRow, col: clampedCol });
    cellRefs.current.get(`${clampedRow}:${clampedCol}`)?.focus();
  };

  const handleGridKeyDown = (
    e: React.KeyboardEvent<HTMLElement>,
    rowIdx: number,
    colIdx: number,
    onActivate: () => void,
  ) => {
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault();
        focusGridCell(rowIdx, colIdx + 1);
        return;
      case 'ArrowLeft':
        e.preventDefault();
        focusGridCell(rowIdx, colIdx - 1);
        return;
      case 'ArrowDown':
        e.preventDefault();
        focusGridCell(rowIdx + 1, colIdx);
        return;
      case 'ArrowUp':
        e.preventDefault();
        focusGridCell(rowIdx - 1, colIdx);
        return;
      case 'Home':
        e.preventDefault();
        focusGridCell(e.ctrlKey ? 0 : rowIdx, 0);
        return;
      case 'End':
        e.preventDefault();
        focusGridCell(e.ctrlKey ? rowCount - 1 : rowIdx, colCount - 1);
        return;
      case 'Enter':
      case ' ':
        e.preventDefault();
        clearPopover();
        onActivate();
        return;
      default:
        return;
    }
  };

  const alertCompanies = matrix.rows.filter(
    (r) => r.disputedCount > 0 || r.riskCount > 0 || r.dataIncomplete,
  ).length;
  const hasIncomplete = matrix.incompleteCompanyCount > 0;

  const clearPopover = () => {
    setActiveTargetKey(null);
    setPopover(null);
    onHoverCompany?.(null);
  };

  const showCellPopover = (
    key: string,
    el: HTMLElement,
    row: CompanyMatrixRow,
    cell: MatrixCategoryCell,
  ) => {
    const badges: VizPopoverBadge[] = [
      { label: `${row.dataIncomplete ? '已读' : '有效'} ${cell.activeCount} 条`, tone: 'navy' },
    ];
    if (cell.disputedCount > 0) {
      badges.push({ label: `争议 ${cell.disputedCount}`, tone: 'disputed' });
    }
    if (cell.riskCount > 0) {
      badges.push({ label: `风险 ${cell.riskCount}`, tone: 'risk' });
    }
    if (row.dataIncomplete) {
      badges.push({ label: '数据不完整', tone: 'invalidated' });
    }

    setActiveTargetKey(key);
    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: `${row.companyName} · ${cell.label}`,
      title:
        cell.coveredTopics > 0
          ? `已覆盖 ${cell.coveredTopics}/${cell.totalTopics} 主题（${cell.coveragePct}%）`
          : `暂未沉淀（0/${cell.totalTopics}）`,
      badges,
      summary: row.dataIncomplete
        ? `该企业画像返回不完整，当前仅统计已获取的 ${cell.activeCount} 条记录（未计入完整均覆）。`
        : cell.coveredTopics > 0
          ? `当前沉淀 ${cell.activeCount} 条有效记忆；点击色块直接定位至该企业的「${cell.shortLabel}」分类视图。`
          : `该企业在「${cell.label}」维度尚无有效记忆记录，可在对话或上传文档后持续补全。`,
      hint: `点击进入「${row.companyName} · ${cell.shortLabel}」`,
    });
  };

  const showRowPopover = (key: string, el: HTMLElement, row: CompanyMatrixRow) => {
    const badges: VizPopoverBadge[] = [
      { label: `${row.dataIncomplete ? '已读' : '有效'} ${row.activeCount} 条`, tone: 'navy' },
      { label: `P0 ${row.coreCovered}/${row.coreTotal}`, tone: 'verified' },
    ];
    if (row.disputedCount > 0) badges.push({ label: `争议 ${row.disputedCount}`, tone: 'disputed' });
    if (row.riskCount > 0) badges.push({ label: `风险 ${row.riskCount}`, tone: 'risk' });
    if (row.dataIncomplete) badges.push({ label: '数据不完整', tone: 'invalidated' });

    setActiveTargetKey(key);
    setPopover({
      anchorRect: el.getBoundingClientRect(),
      kicker: row.sector,
      title: row.companyName,
      badges,
      summary: row.dataIncomplete
        ? `画像数据不完整：当前已读取 ${row.activeCount} 条有效记忆，未计入完整企业平均覆盖率。`
        : `核心 P0 主题覆盖率 ${row.corePct}%，当前已归档 ${row.activeCount} 条有效长期记忆。`,
      hint: `点击进入「${row.companyName}」企业记忆库`,
    });
  };

  return (
    <section
      className="panel-card viz-matrix-card"
      aria-label="多企业五类主题覆盖热力矩阵"
      onMouseLeave={clearPopover}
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
              clearPopover();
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
              {matrix.rows.map((row, rowIdx) => {
                const rowKey = `row:${row.companyId}`;
                const isRowHovered = hoveredCompanyId === row.companyId;
                const safeFocusedRow = Math.min(focusedCoord.row, rowCount - 1);
                const safeFocusedCol = Math.min(focusedCoord.col, colCount - 1);
                const isRowHeaderFocused = safeFocusedRow === rowIdx && safeFocusedCol === 0;
                return (
                  <tr
                    key={row.companyId}
                    role="row"
                    className={`viz-matrix-tr ${row.dataIncomplete ? 'is-incomplete-row' : ''} ${isRowHovered ? 'is-hovered-row' : ''}`}
                    onMouseEnter={() => onHoverCompany?.(row.companyId)}
                    onMouseLeave={() => onHoverCompany?.(null)}
                  >
                    <th
                      ref={registerGridCell(rowIdx, 0)}
                      scope="row"
                      role="rowheader"
                      tabIndex={isRowHeaderFocused ? 0 : -1}
                      className="viz-matrix-company-cell"
                      aria-label={`进入 ${row.companyName} 记忆库`}
                      aria-describedby={activeTargetKey === rowKey ? tooltipId : undefined}
                      onClick={() => {
                        setFocusedCoord({ row: rowIdx, col: 0 });
                        clearPopover();
                        onSelectCompany(row.companyId);
                      }}
                      onKeyDown={(e) =>
                        handleGridKeyDown(e, rowIdx, 0, () => onSelectCompany(row.companyId))
                      }
                      onMouseEnter={(e) => {
                        onHoverCompany?.(row.companyId);
                        showRowPopover(rowKey, e.currentTarget, row);
                      }}
                      onFocus={(e) => {
                        setFocusedCoord({ row: rowIdx, col: 0 });
                        onHoverCompany?.(row.companyId);
                        showRowPopover(rowKey, e.currentTarget, row);
                      }}
                      onMouseLeave={() => {
                        setActiveTargetKey(null);
                        setPopover(null);
                      }}
                      onBlur={clearPopover}
                    >
                      <span className="viz-matrix-company-name">{row.companyName}</span>
                      <span className="viz-matrix-company-count">
                        {row.dataIncomplete ? `已读${row.activeCount}条` : `${row.activeCount}条`}
                      </span>
                    </th>

                    {row.cells.map((cell, catIdx) => {
                      const colIdx = catIdx + 1;
                      const cellKey = `cell:${row.companyId}:${cell.category}`;
                      const lvl = getHeatLevel(cell.coveragePct, cell.coveredTopics);
                      const cellAria = `${row.companyName} ${cell.shortLabel} 已覆盖 ${cell.coveredTopics}/${cell.totalTopics} 主题${cell.disputedCount > 0 ? ` 含争议 ${cell.disputedCount}` : ''}${cell.riskCount > 0 ? ` 含风险 ${cell.riskCount}` : ''}${row.dataIncomplete ? ' 数据不完整' : ''}`;
                      const isCellFocused = safeFocusedRow === rowIdx && safeFocusedCol === colIdx;
                      return (
                        <td
                          ref={registerGridCell(rowIdx, colIdx)}
                          key={cell.category}
                          role="gridcell"
                          tabIndex={isCellFocused ? 0 : -1}
                          className="viz-matrix-td"
                          aria-label={cellAria}
                          aria-describedby={activeTargetKey === cellKey ? tooltipId : undefined}
                          onClick={() => {
                            setFocusedCoord({ row: rowIdx, col: colIdx });
                            clearPopover();
                            onSelectCompanyCategory(row.companyId, cell.category);
                          }}
                          onKeyDown={(e) =>
                            handleGridKeyDown(e, rowIdx, colIdx, () =>
                              onSelectCompanyCategory(row.companyId, cell.category),
                            )
                          }
                          onMouseEnter={(e) => {
                            onHoverCompany?.(row.companyId);
                            showCellPopover(cellKey, e.currentTarget, row, cell);
                          }}
                          onFocus={(e) => {
                            setFocusedCoord({ row: rowIdx, col: colIdx });
                            onHoverCompany?.(row.companyId);
                            showCellPopover(cellKey, e.currentTarget, row, cell);
                          }}
                          onMouseLeave={() => {
                            setActiveTargetKey(null);
                            setPopover(null);
                          }}
                          onBlur={clearPopover}
                        >
                          <span
                            className={`viz-heat-cell lvl-${lvl} ${row.dataIncomplete ? 'is-partial-cell' : ''}`}
                          >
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

                    {(() => {
                      const p0ColIdx = 1 + row.cells.length;
                      const alertColIdx = p0ColIdx + 1;
                      const isP0Focused = safeFocusedRow === rowIdx && safeFocusedCol === p0ColIdx;
                      const isAlertFocused = safeFocusedRow === rowIdx && safeFocusedCol === alertColIdx;
                      const alertParts = [
                        row.disputedCount > 0 ? `争议 ${row.disputedCount}` : null,
                        row.riskCount > 0 ? `风险 ${row.riskCount}` : null,
                        row.dataIncomplete ? '数据不完整' : null,
                      ].filter(Boolean);
                      const alertAria = `${row.companyName} 关注提示：${alertParts.length > 0 ? alertParts.join('，') : '无异常'}`;
                      return (
                        <>
                          <td
                            ref={registerGridCell(rowIdx, p0ColIdx)}
                            role="gridcell"
                            tabIndex={isP0Focused ? 0 : -1}
                            className="viz-matrix-p0-cell"
                            aria-label={`${row.companyName} 核心 P0 覆盖 ${row.coreCovered}/${row.coreTotal}（${row.corePct}%）`}
                            onClick={() => {
                              setFocusedCoord({ row: rowIdx, col: p0ColIdx });
                              clearPopover();
                              onSelectCompany(row.companyId);
                            }}
                            onKeyDown={(e) =>
                              handleGridKeyDown(e, rowIdx, p0ColIdx, () => onSelectCompany(row.companyId))
                            }
                            onFocus={() => {
                              setFocusedCoord({ row: rowIdx, col: p0ColIdx });
                              onHoverCompany?.(row.companyId);
                            }}
                          >
                            <span className="viz-matrix-p0-num">
                              {row.coreCovered}/{row.coreTotal}
                            </span>
                            <span className="viz-matrix-p0-bar" aria-hidden="true">
                              <span style={{ width: `${row.corePct}%` }} />
                            </span>
                          </td>

                          <td
                            ref={registerGridCell(rowIdx, alertColIdx)}
                            role="gridcell"
                            tabIndex={isAlertFocused ? 0 : -1}
                            className="viz-matrix-alert-cell"
                            aria-label={alertAria}
                            onClick={() => {
                              setFocusedCoord({ row: rowIdx, col: alertColIdx });
                              clearPopover();
                              onSelectCompany(row.companyId);
                            }}
                            onKeyDown={(e) =>
                              handleGridKeyDown(e, rowIdx, alertColIdx, () =>
                                onSelectCompany(row.companyId),
                              )
                            }
                            onFocus={() => {
                              setFocusedCoord({ row: rowIdx, col: alertColIdx });
                              onHoverCompany?.(row.companyId);
                            }}
                          >
                            {row.disputedCount > 0 || row.riskCount > 0 || row.dataIncomplete ? (
                              <span className="viz-matrix-alert-dots">
                                {row.disputedCount > 0 && (
                                  <span className="viz-matrix-tag is-disputed">
                                    争议{row.disputedCount}
                                  </span>
                                )}
                                {row.riskCount > 0 && (
                                  <span className="viz-matrix-tag is-risk">风险{row.riskCount}</span>
                                )}
                                {row.dataIncomplete && (
                                  <span className="viz-matrix-tag is-incomplete">数据不完整</span>
                                )}
                              </span>
                            ) : (
                              <span className="viz-matrix-clean">—</span>
                            )}
                          </td>
                        </>
                      );
                    })()}
                  </tr>
                );
              })}
            </tbody>

            <tfoot>
              <tr role="row" className="viz-matrix-tfoot-row">
                <th
                  scope="row"
                  className="viz-matrix-foot-label"
                  title={
                    hasIncomplete
                      ? `仅统计数据完整的 ${matrix.completeCompanyCount} 家企业，排除 ${matrix.incompleteCompanyCount} 家不完整企业`
                      : undefined
                  }
                >
                  {hasIncomplete
                    ? `完整均覆 (${matrix.completeCompanyCount}/${matrix.rows.length})`
                    : '全库均覆'}
                </th>
                {matrix.categoryAverages.map((avg) => (
                  <td key={avg.category} className="viz-matrix-foot-cell">
                    {avg.avgCoveragePct !== null ? (
                      <>
                        <span className="viz-matrix-foot-pct">{avg.avgCoveragePct}%</span>
                        <span className="viz-matrix-foot-bar" aria-hidden="true">
                          <span style={{ width: `${avg.avgCoveragePct}%` }} />
                        </span>
                      </>
                    ) : (
                      <span className="viz-matrix-clean">待补</span>
                    )}
                  </td>
                ))}
                <td className="viz-matrix-foot-cell">
                  <span className="viz-matrix-foot-pct">
                    {matrix.avgCorePct !== null ? `${matrix.avgCorePct}%` : '待补'}
                  </span>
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

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
