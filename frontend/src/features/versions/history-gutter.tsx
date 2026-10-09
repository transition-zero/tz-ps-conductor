import { cn } from "cn";
import type { HistoryRow } from "./history";

const LANE = 14;
// The row's height in px (h-14), so lines meet the rows above and below.
const ROW = 56;
const MID = ROW / 2;

const x = (lane: number) => LANE / 2 + lane * LANE;

export function HistoryGutter({
	row,
	laneCount,
}: {
	row: HistoryRow;
	laneCount: number;
}) {
	return (
		<svg
			aria-hidden
			width={laneCount * LANE}
			height={ROW}
			className="shrink-0 text-muted-foreground/50"
		>
			<g stroke="currentColor" strokeWidth={1.5} fill="none">
				{row.above.map((lane) => (
					<line key={`a${lane}`} x1={x(lane)} y1={0} x2={x(lane)} y2={MID} />
				))}
				{row.below.map((lane) => (
					<line key={`b${lane}`} x1={x(lane)} y1={MID} x2={x(lane)} y2={ROW} />
				))}
				{row.joining.map((lane) => (
					<line
						key={`j${lane}`}
						x1={x(lane)}
						y1={0}
						x2={x(row.lane)}
						y2={MID}
					/>
				))}
			</g>
			<circle
				cx={x(row.lane)}
				cy={MID}
				r={4}
				className={cn(
					row.current ? "fill-primary" : "fill-background stroke-current",
				)}
				strokeWidth={1.5}
			/>
		</svg>
	);
}
