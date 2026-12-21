import {
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type PointerEvent as InputPointerEvent,
} from "react";

import type { UsageModelRow, UsageReport } from "../../src/page-server/usage-report.ts";
import {
    areaPath,
    axisMoney,
    axisTicks,
    axisTokens,
    bucketAxisLabel,
    bucketRangeLabel,
    CHART_HEIGHT,
    chartBands,
    chartScale,
    chartSeries,
    labelIndices,
    monotonePath,
    nearestIndex,
    tokenAmount,
    type ChartMetric,
} from "./chart.ts";
import { spendShare, tokenShare } from "./model-table.ts";
import { money } from "./money.ts";

interface MetricText {
    readonly title: string;
    readonly image: string;
    readonly shareOf: string;
    readonly empty: string;
    /** Smallest axis peak, so a quiet window still gets distinct tick labels. */
    readonly peakFloor: number;
    readonly axis: (value: number) => string;
    readonly amount: (value: number) => string;
}

const METRIC_TEXT: Readonly<Record<ChartMetric, MetricText>> = {
    spend: {
        title: "Spend over time",
        image: "Stacked spend by model",
        shareOf: "of spend",
        empty: "unpriced",
        peakFloor: 0.01,
        axis: axisMoney,
        amount: money,
    },
    tokens: {
        title: "Tokens over time",
        image: "Stacked tokens by model",
        shareOf: "of tokens",
        empty: "no tokens",
        peakFloor: 10,
        axis: axisTokens,
        amount: tokenAmount,
    },
};

function ChartModelList({
    metric,
    models,
}: {
    readonly metric: ChartMetric;
    readonly models: readonly UsageModelRow[];
}) {
    const text = METRIC_TEXT[metric];
    const listRef = useRef<HTMLUListElement>(null);
    const [overflowing, setOverflowing] = useState(false);
    const named = useMemo(() => chartSeries(models, metric), [models, metric]);
    const sum = named.reduce((total, series) => total + series.amount, 0);
    useLayoutEffect(() => {
        const node = listRef.current;
        if (node === null) return;
        const update = () => {
            setOverflowing(node.scrollHeight > node.clientHeight + 1);
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
    }, [named]);
    if (named.length === 0) return null;
    return (
        <ul
            ref={listRef}
            className={`chart-models${overflowing ? " fade" : ""}`}
        >
            {named.map((model) => {
                const share = metric === "spend"
                    ? spendShare([model.row])
                    : tokenShare(model.amount, sum);
                return (
                    <li key={model.key}>
                        <i className={`swatch ${model.tone}`} />
                        <span className="name" title={model.key}>{model.key}</span>
                        <span className="meta">
                            {share.percentage === undefined
                                ? <span className="faint">{"\u2014"} {text.empty}</span>
                                : (
                                    <>
                                        <b>{text.amount(model.amount)}</b>
                                        {" · "}
                                        {share.label} {text.shareOf}
                                    </>
                                )}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

export function UsageChart({
    metric,
    timeline,
    bucket,
    models,
}: {
    readonly metric: ChartMetric;
    readonly timeline: UsageReport["timeline"];
    readonly bucket: UsageReport["timelineBucket"];
    readonly models: readonly UsageModelRow[];
}) {
    const text = METRIC_TEXT[metric];
    const plotRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);
    const [active, setActive] = useState<number | undefined>();
    const { bands, totals } = useMemo(
        () => chartBands(timeline, models, metric),
        [timeline, models, metric],
    );
    const count = timeline.length;
    const scale = chartScale(width, count, Math.max(...totals, text.peakFloor));

    useEffect(() => {
        const node = plotRef.current;
        if (node === null) return;
        const measure = () => setWidth(node.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        setActive(undefined);
    }, [timeline]);

    let running = timeline.map(() => 0);
    const cumulative = bands.map((band) => {
        running = running.map((value, index) => value + band.values[index]!);
        return running;
    });
    const drawXs = count === 1
        ? [scale.padLeft, scale.padLeft + scale.plotWidth]
        : timeline.map((_, index) => scale.x(index));
    const drawYs = (values: readonly number[]): number[] => (count === 1
        ? [values[0] ?? 0, values[0] ?? 0]
        : [...values]).map(scale.y);

    const show = (index: number | undefined) => {
        setActive(index);
    };

    const onPointer = (event: InputPointerEvent<HTMLDivElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const ratio = (event.clientX - rect.left - scale.padLeft)
            / Math.max(scale.plotWidth, 1);
        if (ratio < -0.02 || ratio > 1.02) {
            show(undefined);
            return;
        }
        show(nearestIndex(count, ratio));
    };

    const point = active === undefined ? undefined : timeline[active];
    const tooltipLeft = active === undefined
        ? 0
        : (() => {
            const x = scale.x(active);
            return x + 12 + 240 > width
                ? Math.max(0, x - 12 - 240)
                : x + 12;
        })();

    return (
        <div className="usage-chart">
            <ChartModelList metric={metric} models={models} />
            <div
                ref={plotRef}
                className="chart-plot"
                tabIndex={0}
                aria-label={`${text.title}. ${count} ${bucket} buckets. Use the left and right arrows to read one.`}
                onPointerMove={onPointer}
                onPointerLeave={() => show(undefined)}
                onFocus={() => setActive((current) => current ?? count - 1)}
                onBlur={() => show(undefined)}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        show(undefined);
                        return;
                    }
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
                        return;
                    }
                    event.preventDefault();
                    const current = active ?? count - 1;
                    const step = event.key === "ArrowLeft" ? -1 : 1;
                    show(Math.min(Math.max(current + step, 0), count - 1));
                }}
            >
                {width > 0
                    ? (
                        <svg
                            className="chart-svg"
                            width={width}
                            height={CHART_HEIGHT}
                            viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
                            role="img"
                            aria-label={text.image}
                        >
                            {axisTicks(scale.max).map((value) => (
                                <g key={`grid-${value}`}>
                                    <line
                                        className="chart-grid"
                                        x1={scale.padLeft}
                                        x2={width - scale.padRight}
                                        y1={scale.y(value)}
                                        y2={scale.y(value)}
                                    />
                                    <text
                                        className="chart-y"
                                        x={scale.padLeft - 10}
                                        y={scale.y(value) + 4}
                                        textAnchor="end"
                                    >
                                        {text.axis(value)}
                                    </text>
                                </g>
                            ))}
                            {[...bands].reverse().map((band, reversed) => {
                                const index = bands.length - 1 - reversed;
                                const lower = index === 0
                                    ? undefined
                                    : drawYs(cumulative[index - 1]!);
                                return (
                                    <path
                                        key={`area-${band.key}`}
                                        className={`chart-band ${band.tone}`}
                                        d={areaPath(
                                            drawXs,
                                            drawYs(cumulative[index]!),
                                            lower,
                                            scale.y(0),
                                        )}
                                    />
                                );
                            })}
                            {[...bands].reverse().map((band, reversed) => {
                                const index = bands.length - 1 - reversed;
                                return (
                                    <path
                                        key={`edge-${band.key}`}
                                        className={`chart-edge ${band.tone}`}
                                        d={monotonePath(
                                            drawXs,
                                            drawYs(cumulative[index]!),
                                        )}
                                    />
                                );
                            })}
                            {labelIndices(count).map((index) => {
                                const x = count === 1
                                    ? scale.x(0)
                                    : index === 0
                                    ? scale.padLeft
                                    : index === count - 1
                                    ? width - scale.padRight
                                    : scale.x(index);
                                const anchor = count === 1 || index === 0
                                    ? "start"
                                    : index === count - 1
                                    ? "end"
                                    : "middle";
                                return (
                                    <text
                                        key={`x-${index}`}
                                        className="chart-x"
                                        x={x}
                                        y={CHART_HEIGHT - 5}
                                        textAnchor={count === 1 ? "middle" : anchor}
                                    >
                                        {bucketAxisLabel(timeline[index]!, bucket)}
                                    </text>
                                );
                            })}
                            {active === undefined
                                ? undefined
                                : (
                                    <line
                                        className="chart-cross"
                                        x1={scale.x(active)}
                                        x2={scale.x(active)}
                                        y1={scale.padTop}
                                        y2={scale.padTop + scale.plotHeight}
                                    />
                                )}
                        </svg>
                    )
                    : undefined}
                {active === undefined || point === undefined
                    ? undefined
                    : (
                        <div
                            className="chart-tip on"
                            style={{ left: tooltipLeft, top: scale.padTop }}
                        >
                            <div className="when">
                                {bucketRangeLabel(point, bucket)}
                            </div>
                            {bands.map((band) => (
                                <div key={band.key} className="row">
                                    <i className={`key ${band.tone}`} />
                                    <span className="name">{band.label}</span>
                                    <span className="val">
                                        {text.amount(band.values[active]!)}
                                    </span>
                                </div>
                            ))}
                            <div className="row total">
                                <span />
                                <span className="name">Total</span>
                                <span className="val">{text.amount(totals[active]!)}</span>
                            </div>
                        </div>
                    )}
            </div>
        </div>
    );
}
