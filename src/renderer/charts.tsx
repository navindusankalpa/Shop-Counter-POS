import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
]);

interface EChartProps {
  readonly option: EChartsCoreOption;
  readonly label: string;
  readonly height?: number;
  /** Fill the height of the parent instead of using a fixed height (used by full screen panels). */
  readonly fill?: boolean;
}

/** A chart that resizes with its panel. Values are already formatted in the option. */
export function EChart({ option, label, height = 300, fill = false }: EChartProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const chart = echarts.init(element);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={ref}
      className={fill ? 'chart-box chart-box-fill' : 'chart-box'}
      role="img"
      aria-label={label}
      style={fill ? undefined : { height }}
    />
  );
}

interface ChartPanelProps {
  readonly title: string;
  readonly label: string;
  readonly option: EChartsCoreOption;
  readonly height?: number;
  readonly wide?: boolean;
}

/**
 * A chart in a card with a Full screen button. Full screen fills the work area to the right of the
 * sidebar, so the navigation stays visible. Esc or the same button returns to the page.
 */
export function ChartPanel({ title, label, option, height = 380, wide = false }: ChartPanelProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const className = [
    'card',
    'chart-panel',
    wide ? 'chart-card-wide' : '',
    expanded ? 'chart-panel-expanded' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className={className} aria-label={label}>
      <div className="chart-panel-header">
        <h2 className="section-title">{title}</h2>
        <button
          type="button"
          className="btn btn-secondary"
          aria-pressed={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            {expanded ? 'fullscreen_exit' : 'fullscreen'}
          </span>
          {expanded ? 'Exit full screen' : 'Full screen'}
        </button>
      </div>
      <EChart option={option} label={label} height={height} fill={expanded} />
    </section>
  );
}