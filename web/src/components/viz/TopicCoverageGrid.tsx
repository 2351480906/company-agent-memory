import { useId, useMemo, useState } from 'react';
import type { CompanyProfileView, MemoryRecordView } from '../../services/memory-client.js';
import {
  buildTopicPuzzleGrid,
  type TopicPuzzleCategoryGroup,
  type TopicPuzzleTile,
} from '../../services/viz-metrics.js';
import { ChevronDownIcon, ChevronUpIcon } from '../Icons.js';
import { VizHoverPopover, type VizPopoverBadge, type VizPopoverData } from './VizHoverPopover.js';

/**
 * Level 2 "记忆印象": V1.3 41-Topic Coverage Puzzle Grid.
 * Displays all 41 frozen topics across 5 categories as minimalist 1-line puzzle tiles:
 * - Solid tinted = covered (navy / disputed / risk / tracking)
 * - Dashed rice-paper outline = uncovered gap (subtle P0 badge on core P0 gaps)
 * Hover reveals full impression via shared VizHoverPopover; click opens memory detail or expands gaps.
 */
export function TopicCoverageGrid({
  profile,
  asOf,
  onOpenMemory,
  onClickGap,
}: {
  profile: CompanyProfileView;
  asOf: string | null;
  onOpenMemory: (record: MemoryRecordView, versionIndex?: number) => void;
  onClickGap: (topicKey: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [popover, setPopover] = useState<VizPopoverData | null>(null);
  const [describedKey, setDescribedKey] = useState<string | null>(null);
  const tooltipId = useId();

  const clearPopover = () => {
    setPopover(null);
    setDescribedKey(null);
  };

  const grid = useMemo(() => buildTopicPuzzleGrid(profile, asOf), [profile, asOf]);

  const showTilePopover = (
    el: HTMLElement,
    group: TopicPuzzleCategoryGroup,
    tile: TopicPuzzleTile,
  ) => {
    setDescribedKey(tile.topicKey);
    if (tile.primaryRecord) {
      const snap = tile.primaryRecord.current;
      const badges: VizPopoverBadge[] = [];
      if (tile.state === 'disputed') badges.push({ label: '存在争议', tone: 'disputed' });
      if (tile.state === 'risk') badges.push({ label: '活跃风险', tone: 'risk' });
      if (tile.state === 'tracking') badges.push({ label: '跟踪中', tone: 'tracking' });
      if (tile.isCoreP0) badges.push({ label: '核心 P0', tone: 'navy' });

      setPopover({
        anchorRect: el.getBoundingClientRect(),
        kicker:
          tile.memories.length > 1
            ? `${group.label} · 共 ${tile.memories.length} 条记忆`
            : `${group.label} · v${snap.version}`,
        title: tile.label,
        badges,
        summary: snap.impression ?? snap.title,
        hint: '点击打开记忆详情',
      });
    } else {
      setPopover({
        anchorRect: el.getBoundingClientRect(),
        kicker: group.label,
        title: `${tile.label}（待补充）`,
        badges: tile.isCoreP0
          ? [{ label: '核心 P0 缺口', tone: 'disputed' }]
          : [{ label: '待补充', tone: 'invalidated' }],
        summary: tile.isCoreP0
          ? '属于企业核心画像与经营必看 P0 主题，当前时点尚未沉淀有效记忆。'
          : '当前时点该主题尚未沉淀有效记忆，可在后续研审对话或上传材料中持续补全。',
        hint: '点击展开下方信息缺口清单',
      });
    }
  };

  return (
    <section
      className="panel-card viz-puzzle-card"
      aria-label="41 主题覆盖全景拼图"
      onMouseLeave={clearPopover}
    >
      <div className="viz-puzzle-head">
        <div className="viz-col-head">
          <span className="viz-col-title">41 主题覆盖全景拼图</span>
          <span className="viz-col-sub">
            已覆盖 {grid.coveredTopics}/{grid.totalTopics} 主题 · 核心 P0 {grid.p0Covered}/
            {grid.p0Total}
          </span>
        </div>

        <div className="viz-puzzle-head-right">
          {!collapsed && (
            <div className="viz-puzzle-legend" aria-label="主题拼图图例">
              <span className="viz-legend-pair">
                <i className="viz-puzzle-swatch is-covered" aria-hidden="true" />
                已沉淀
              </span>
              <span className="viz-legend-pair">
                <i className="viz-dot tone-disputed" aria-hidden="true" />
                争议
              </span>
              <span className="viz-legend-pair">
                <i className="viz-dot tone-risk" aria-hidden="true" />
                风险
              </span>
              <span className="viz-legend-pair">
                <i className="viz-dot tone-tracking" aria-hidden="true" />
                跟踪
              </span>
              <span className="viz-legend-pair">
                <i className="viz-puzzle-swatch is-gap" aria-hidden="true" />
                待补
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
            <span>{collapsed ? '展开拼图' : '收起拼图'}</span>
            {collapsed ? <ChevronDownIcon size={12} /> : <ChevronUpIcon size={12} />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="viz-puzzle-groups">
          {grid.groups.map((group) => (
            <div key={group.category} className="viz-puzzle-row">
              <div className="viz-puzzle-cat">
                <span className="viz-puzzle-cat-name">{group.shortLabel}</span>
                <span className="viz-puzzle-cat-ratio">
                  {group.coveredCount}/{group.totalCount}
                </span>
              </div>

              <div className="viz-puzzle-tiles" role="group" aria-label={`${group.shortLabel}主题格阵`}>
                {group.tiles.map((tile) => {
                  const isCovered = tile.primaryRecord !== null;
                  const stateLabel =
                    tile.state === 'disputed'
                      ? '存在争议'
                      : tile.state === 'risk'
                        ? '活跃风险'
                        : tile.state === 'tracking'
                          ? '跟踪中'
                          : isCovered
                            ? '已覆盖'
                            : tile.isCoreP0
                              ? '核心缺口'
                              : '待补充';

                  return (
                    <button
                      type="button"
                      key={tile.topicKey}
                      className={`viz-puzzle-tile is-${tile.state} ${tile.isCoreP0 ? 'is-p0' : ''}`}
                      aria-label={`主题格：${tile.label}（${stateLabel}）`}
                      aria-describedby={describedKey === tile.topicKey ? tooltipId : undefined}
                      onClick={() => {
                        clearPopover();
                        if (tile.primaryRecord) {
                          onOpenMemory(tile.primaryRecord, 0);
                        } else {
                          onClickGap(tile.topicKey);
                        }
                      }}
                      onMouseEnter={(e) => showTilePopover(e.currentTarget, group, tile)}
                      onFocus={(e) => showTilePopover(e.currentTarget, group, tile)}
                      onMouseLeave={clearPopover}
                      onBlur={clearPopover}
                    >
                      {(tile.state === 'disputed' ||
                        tile.state === 'risk' ||
                        tile.state === 'tracking') && (
                        <i
                          className={`viz-dot ${
                            tile.state === 'disputed'
                              ? 'tone-disputed'
                              : tile.state === 'risk'
                                ? 'tone-risk'
                                : 'tone-tracking'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="viz-puzzle-tile-label">{tile.label}</span>
                      {tile.primaryRecord ? (
                        <span className="viz-puzzle-tile-ver">
                          v{tile.primaryRecord.current.version}
                        </span>
                      ) : tile.isCoreP0 ? (
                        <span className="viz-puzzle-p0-tag">P0</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <VizHoverPopover id={tooltipId} data={popover} />
    </section>
  );
}
