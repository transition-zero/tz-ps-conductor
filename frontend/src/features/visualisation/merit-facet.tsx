import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import {
	type Facet,
	IMPORTS,
	niceTicks,
	tickDigits,
} from "@/features/visualisation/merit-order";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

const percent = (value: number) => `${Math.min(100, Math.max(0, value))}%`;

export function MeritFacet({
	facet,
	top,
	bottom,
	width,
	colourOf,
	costUnit,
	onHide,
	caption = true,
}: {
	facet: Facet;
	top: number;
	bottom: number;
	width: number;
	colourOf: (carrier: string) => string;
	costUnit: string;
	onHide?: () => void;
	/** Whether it names its bus; a panel that names the bus already leaves it out. */
	caption?: boolean;
}) {
	const { t, i18n } = useLingui();
	// Three significant figures, so a price of 0.046 does not read as 0.
	const number = (value: number) =>
		i18n.number(
			value,
			Math.abs(value) >= 100
				? { maximumFractionDigits: 0 }
				: { maximumSignificantDigits: 3 },
		);
	// Each is a share of the plot: across from its left edge, up from its floor.
	const x = (mw: number) => (mw / width) * 100;
	const y = (cost: number) => ((cost - bottom) / (top - bottom || 1)) * 100;
	const zero = y(0);
	const ticks = niceTicks(bottom, top);
	const digits = tickDigits(ticks);
	const axisNumber = (value: number) =>
		i18n.number(value, {
			notation: Math.abs(value) >= 10_000 ? "compact" : "standard",
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		});
	const mwTicks = niceTicks(0, width, 4);
	const mwDigits = tickDigits(mwTicks);
	const [hover, setHover] = useState<{ name: string; x: number; y: number }>();
	const plot = useRef<HTMLDivElement>(null);
	const show = (name: string, clientX: number, clientY: number) => {
		const box = plot.current?.getBoundingClientRect();
		if (box) setHover({ name, x: clientX - box.left, y: clientY - box.top });
	};
	let left = 0;
	const blocks = facet.blocks.map((block) => {
		const from = left;
		left += block.available;
		return { ...block, from };
	});
	return (
		<figure className="relative flex h-56 min-w-0 flex-col gap-1">
			<figcaption className="flex min-w-0 items-center justify-between gap-2 text-xs">
				{caption && (
					<span className="truncate font-medium" title={facet.bus}>
						{facet.bus}
					</span>
				)}
				<span className="ms-auto shrink-0 text-muted-foreground tabular-nums">
					{facet.price === null ? "" : `${number(facet.price)} ${costUnit}`}
				</span>
				{onHide && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t`Hide ${facet.bus}`}
						title={t`Hide this chart`}
						onClick={onHide}
					>
						<XIcon />
					</Button>
				)}
			</figcaption>
			{costUnit && (
				<span className="text-muted-foreground text-xs">{costUnit}</span>
			)}
			<div className="flex min-h-0 flex-1 gap-1.5">
				<div
					aria-hidden
					className="relative w-12 shrink-0 text-end text-muted-foreground text-xs tabular-nums"
				>
					{ticks.map((tick) => (
						<span
							key={tick}
							className="absolute end-0 translate-y-1/2 leading-none"
							style={{ bottom: percent(y(tick)) }}
						>
							{axisNumber(tick)}
						</span>
					))}
				</div>
				<div
					ref={plot}
					className="relative min-h-0 flex-1 rounded-sm bg-muted/40"
				>
					{ticks.map((tick) => (
						<div
							key={tick}
							aria-hidden
							className={cn(
								"absolute inset-x-0 border-t",
								tick === 0 ? "border-border" : "border-border/50",
							)}
							style={{ bottom: percent(y(tick)) }}
						/>
					))}
					{blocks.map((block) => {
						const imported = block.carrier === IMPORTS;
						const colour = imported ? undefined : colourOf(block.carrier);
						const floor = Math.min(zero, y(block.cost));
						const height = Math.abs(y(block.cost) - zero);
						const label = imported
							? t`Imports, ${number(block.dispatch)} MW`
							: t`${block.name}, ${block.carrier}: ${number(block.dispatch)} MW at ${number(block.cost)} ${costUnit}`;
						return (
							<button
								key={block.name}
								type="button"
								aria-label={label}
								onMouseMove={(event) =>
									show(block.name, event.clientX, event.clientY)
								}
								onMouseLeave={() => setHover(undefined)}
								onFocus={(event) => {
									const box = event.currentTarget.getBoundingClientRect();
									show(block.name, box.left + box.width / 2, box.top);
								}}
								onBlur={() => setHover(undefined)}
								className={cn(
									"absolute min-h-0.5 min-w-px cursor-default overflow-hidden border outline-none focus-visible:ring-2 focus-visible:ring-ring",
									imported && "border-muted-foreground bg-muted-foreground/50",
									hover !== undefined &&
										hover.name !== block.name &&
										"opacity-50",
								)}
								style={{
									left: percent(x(block.from)),
									width: percent(x(block.available)),
									bottom: percent(floor),
									height: percent(height),
									...(colour && {
										borderColor: colour,
										backgroundColor: `color-mix(in srgb, ${colour} 25%, transparent)`,
									}),
								}}
							>
								{!imported && (
									<span
										aria-hidden
										className="absolute inset-y-0 start-0"
										style={{
											width: percent(
												(Math.min(block.dispatch, block.available) /
													(block.available || 1)) *
													100,
											),
											backgroundColor: colour,
										}}
									/>
								)}
							</button>
						);
					})}
					{blocks.map((block) => (
						<div
							key={block.name}
							aria-hidden
							className="pointer-events-none absolute bottom-0 h-2 border-foreground/70 border-s"
							style={{ left: percent(x(block.from + block.available)) }}
						/>
					))}
					{facet.price !== null && (
						<div
							aria-hidden
							className="pointer-events-none absolute inset-x-0 border-foreground border-t"
							style={{ bottom: percent(y(facet.price)) }}
						/>
					)}
					{facet.load !== null && facet.load > 0 && (
						<div
							aria-hidden
							className="pointer-events-none absolute inset-y-0 border-foreground border-s-3 border-dashed"
							style={{ left: percent(x(facet.load)) }}
						/>
					)}
					{hover && (
						<MeritFacetTooltip
							facet={facet}
							name={hover.name}
							x={hover.x}
							y={hover.y}
							right={hover.x > (plot.current?.clientWidth ?? 0) / 2}
							colourOf={colourOf}
							costUnit={costUnit}
							number={number}
						/>
					)}
				</div>
			</div>
			<div
				aria-hidden
				className="relative ms-13.5 h-3.5 shrink-0 text-muted-foreground text-xs tabular-nums"
			>
				{mwTicks.map((tick) => (
					<span
						key={tick}
						className="absolute top-0 -translate-x-1/2 leading-none"
						style={{ left: percent(x(tick)) }}
					>
						{i18n.number(tick, {
							minimumFractionDigits: mwDigits,
							maximumFractionDigits: mwDigits,
						})}
					</span>
				))}
			</div>
			<div className="flex justify-between gap-2 ps-13.5 text-muted-foreground text-xs tabular-nums">
				<span className="truncate">
					{[
						facet.load === null ? "" : t`Demand ${number(facet.load)} MW`,
						facet.exports > 0 ? t`exports ${number(facet.exports)} MW` : "",
					]
						.filter(Boolean)
						.join(" · ")}
				</span>
				<span className="shrink-0">{t`MW`}</span>
			</div>
		</figure>
	);
}

function MeritFacetTooltip({
	facet,
	name,
	x,
	y,
	right,
	colourOf,
	costUnit,
	number,
}: {
	facet: Facet;
	name: string;
	x: number;
	y: number;
	right: boolean;
	colourOf: (carrier: string) => string;
	costUnit: string;
	number: (value: number) => string;
}) {
	const { t } = useLingui();
	// Read from the facet at each render, so the numbers move with the map's step.
	const block = facet.blocks.find((each) => each.name === name);
	if (!block) return null;
	const imported = block.carrier === IMPORTS;
	const price = facet.price === null ? undefined : number(facet.price);
	const unit = (value: string) => (costUnit ? `${value} ${costUnit}` : value);
	const technology = facet.blocks.filter(
		({ carrier }) => carrier === block.carrier,
	);
	const technologySupply = technology.reduce(
		(total, { dispatch }) => total + dispatch,
		0,
	);
	const technologyName = block.carrier || t`No carrier`;
	const rows: [string, string][] = imported
		? [
				[t`Supplying`, t`${number(block.dispatch)} MW`],
				...(price
					? [[t`Price at the bus`, unit(price)] as [string, string]]
					: []),
			]
		: [
				[
					t`Supplying`,
					t`${number(block.dispatch)} of ${number(block.available)} MW available`,
				],
				[t`Bid (marginal cost)`, unit(number(block.cost))],
				...(price
					? [[t`Price received`, unit(price)] as [string, string]]
					: []),
				...(technology.length > 1
					? [
							[
								t`All ${technologyName} here`,
								t`${number(technologySupply)} MW from ${technology.length} units`,
							] as [string, string],
						]
					: []),
			];
	return (
		<div
			role="tooltip"
			className={cn(
				"pointer-events-none absolute z-10 w-max max-w-64 rounded-md border bg-popover px-2.5 py-2 text-popover-foreground text-xs shadow-float",
				right && "-translate-x-full",
			)}
			style={{ left: right ? x - 8 : x + 12, top: y + 16 }}
		>
			<p className="flex items-center gap-1.5 font-medium">
				<span
					aria-hidden
					className={cn(
						"size-2.5 shrink-0 rounded-xs",
						imported && "bg-muted-foreground/50",
					)}
					style={
						imported ? undefined : { backgroundColor: colourOf(block.carrier) }
					}
				/>
				{imported ? t`Imports into ${facet.bus}` : block.name}
			</p>
			{!imported && <p className="text-muted-foreground">{technologyName}</p>}
			<dl className="mt-1.5 flex flex-col gap-0.5 tabular-nums">
				{rows.map(([term, value]) => (
					<div key={term} className="flex justify-between gap-3">
						<dt className="text-muted-foreground">{term}</dt>
						<dd className="text-end">{value}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}
