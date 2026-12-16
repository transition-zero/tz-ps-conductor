import { useLingui } from "@lingui/react/macro";
import { useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { RangeSlider } from "@/ui/slider";

export interface NumberBounds {
	// An end left out is open.
	min?: number;
	max?: number;
}

const BINS = 24;
// The share of the values a far larger one cannot stretch the scale past.
const MOST = 0.98;
// How many times as long the largest value must make the scale to be folded.
const FAR = 1.5;

const MOVES = new Set([
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"PageUp",
	"PageDown",
	"Home",
	"End",
]);

// Drops the binary noise of a multiple of a decimal step.
const tidy = (value: number) =>
	Number.isInteger(value) ? value : Number(value.toPrecision(15));

interface Scale {
	// The least and largest values, which a still scale shows as its ends.
	least: number | undefined;
	largest: number | undefined;
	from: number;
	to: number;
	step: number;
	// Off with no two values a handle can tell apart, or a span too long for a number, when
	// `from` and `to` mean nothing.
	moves: boolean;
	// Values past `to` are folded into the last bin.
	folded: boolean;
	// The bin of each number, as given.
	binOf: number[];
	bins: { at: number; count: number }[];
}

const emptyBins = () =>
	Array.from({ length: BINS }, (_, at) => ({ at, count: 0 }));

// One bar in the middle, for every number there is.
function stillScale(
	numbers: readonly number[],
	least: number | undefined,
	largest: number | undefined,
): Scale {
	const middle = BINS / 2;
	return {
		least,
		largest,
		from: 0,
		to: 1,
		step: 1,
		moves: false,
		folded: false,
		binOf: numbers.map(() => middle),
		bins: emptyBins().map(({ at }) => ({
			at,
			count: at === middle ? numbers.length : 0,
		})),
	};
}

function scaleOf(numbers: readonly number[]): Scale {
	const sorted = Float64Array.from(numbers).sort();
	const least = sorted[0];
	const largest = sorted.at(-1);
	const most = sorted[Math.ceil(sorted.length * MOST) - 1];
	if (
		least === undefined ||
		largest === undefined ||
		most === undefined ||
		least === largest
	)
		return stillScale(numbers, least, largest);
	const folded = most > least && largest - least > FAR * (most - least);
	const end = folded ? most : largest;
	const round = 10 ** Math.floor(Math.log10((end - least) / 100));
	const step = numbers.every(Number.isInteger) ? Math.max(1, round) : round;
	const from = tidy(Math.floor(tidy(least / step)) * step);
	const to = tidy(Math.ceil(tidy(end / step)) * step);
	// Base UI rounds a value to at most 12 decimals.
	if (step < 1e-12 || !Number.isFinite(to - from) || to <= from)
		return stillScale(numbers, least, largest);
	const bins = emptyBins();
	const binOf = numbers.map((each) => {
		// A value can round to just under `from`.
		const at = Math.max(
			0,
			Math.min(BINS - 1, Math.floor(((each - from) / (to - from)) * BINS)),
		);
		const bin = bins[at];
		if (bin !== undefined) bin.count += 1;
		return at;
	});
	return { least, largest, from, to, step, moves: true, folded, binOf, bins };
}

// Commas only where they group digits in threes; undefined for what is no number.
const TYPED = /^[+-]?(\d{1,3}(,\d{3})+|\d+|(?=\.\d))(\.\d*)?(e[+-]?\d+)?$/i;

function readNumber(text: string): number | undefined {
	const read = TYPED.test(text) ? Number(text.replaceAll(",", "")) : Number.NaN;
	return Number.isFinite(read) ? read : undefined;
}

/**
 * A histogram of `numbers` with a handle and a box for each end of a range. `onMove`
 * hears a handle on its way, and `onSettle` where it was left.
 */
export function NumberRange({
	numbers,
	kept,
	unit,
	format,
	bounds,
	onMove,
	onSettle,
	onType,
}: {
	// Finite, and the same array while it holds the same numbers.
	numbers: readonly number[];
	// Whether the number at that index is selected; a bin of none is greyed.
	kept: (index: number) => boolean;
	unit: string | null;
	format: (value: number) => string;
	bounds: NumberBounds;
	onMove: (bounds: NumberBounds) => void;
	onSettle: (bounds: NumberBounds) => void;
	onType: (bounds: NumberBounds) => void;
}) {
	const { t } = useLingui();
	const scale = useMemo(() => scaleOf(numbers), [numbers]);
	const { from, to, step, moves, bins } = scale;
	const peak = Math.max(1, ...bins.map(({ count }) => count));
	const lit = new Set(scale.binOf.filter((_, index) => kept(index)));
	const within = (value: number) => Math.min(to, Math.max(from, value));
	const value = [within(bounds.min ?? from), within(bounds.max ?? to)] as const;

	const moved = useRef<NumberBounds>(undefined);
	// The key that moves a handle, whose release settles it; Shift's does not.
	const movedBy = useRef<string>(undefined);
	const settle = () => {
		movedBy.current = undefined;
		if (moved.current === undefined) return;
		onSettle(moved.current);
		moved.current = undefined;
	};
	// A handle that meets the other takes its bound as it is, which `tidy` could cross.
	const metMax = (min: number) =>
		bounds.max === value[1] && Math.max(min, tidy(min)) >= bounds.max
			? bounds.max
			: tidy(min);
	const metMin = (max: number) =>
		bounds.min === value[0] && Math.min(max, tidy(max)) <= bounds.min
			? bounds.min
			: tidy(max);
	const move = ([min = from, max = to]: readonly number[]) => {
		const next = boundsOf(
			min === value[0] ? bounds.min : min <= from ? undefined : metMax(min),
			max === value[1] ? bounds.max : max >= to ? undefined : metMin(max),
		);
		moved.current = next;
		onMove(next);
	};

	const still = (end: number | undefined) =>
		end === undefined ? "—" : format(end);
	const least = moves ? format(from) : still(scale.least);
	const largest = moves
		? `${format(to)}${scale.folded ? "+" : ""}`
		: still(scale.largest);
	const withUnit = (text: string) => (unit === null ? text : `${text} ${unit}`);
	return (
		<div className="flex flex-col gap-2">
			<div aria-hidden className="flex h-16 items-end gap-0.5">
				{bins.map(({ at, count }) => (
					<span
						key={at}
						data-slot="bin"
						className={cn(
							"flex-1 rounded-t-xs",
							lit.has(at)
								? "bg-brand/10 inset-ring inset-ring-brand/55"
								: "bg-border-strong",
						)}
						style={{
							height: `${count === 0 ? 0 : Math.max(6, (count / peak) * 100)}%`,
						}}
					/>
				))}
			</div>
			<RangeSlider
				value={value}
				min={from}
				max={to}
				step={step}
				largeStep={tidy(step * 10)}
				disabled={!moves}
				thumbCollisionBehavior="none"
				getAriaLabel={(index) => (index === 0 ? t`Minimum` : t`Maximum`)}
				getAriaValueText={(_, __, index) => {
					const bound = index === 0 ? bounds.min : bounds.max;
					const open = index === 0 ? least : largest;
					return withUnit(bound === undefined ? open : format(bound));
				}}
				onValueChange={move}
				// A key held down commits at each repeat, so a key's move settles on release.
				onValueCommitted={(_, { reason }) => {
					if (reason !== "keyboard") settle();
				}}
				// Captured, as a thumb stops its arrow keys from reaching the root.
				onKeyDownCapture={(event) => {
					if (MOVES.has(event.key)) movedBy.current ??= event.key;
				}}
				onKeyUp={(event) => {
					if (event.key === movedBy.current) settle();
				}}
				onBlur={settle}
			/>
			<div className="flex items-end gap-2">
				<BoundInput
					label={unit === null ? t`Minimum` : t`Minimum (${unit})`}
					value={bounds.min}
					placeholder={least}
					onType={(min) =>
						onType(
							boundsOf(
								min,
								min !== undefined &&
									bounds.max !== undefined &&
									min > bounds.max
									? undefined
									: bounds.max,
							),
						)
					}
				/>
				<span aria-hidden className="pb-1 text-muted-foreground">
					{"–"}
				</span>
				<BoundInput
					label={unit === null ? t`Maximum` : t`Maximum (${unit})`}
					value={bounds.max}
					placeholder={largest}
					onType={(max) =>
						onType(
							boundsOf(
								max !== undefined &&
									bounds.min !== undefined &&
									max < bounds.min
									? undefined
									: bounds.min,
								max,
							),
						)
					}
				/>
			</div>
		</div>
	);
}

const boundsOf = (
	min: number | undefined,
	max: number | undefined,
): NumberBounds => ({
	...(min !== undefined && { min }),
	...(max !== undefined && { max }),
});

function BoundInput({
	label,
	value,
	placeholder,
	onType,
}: {
	label: string;
	value: number | undefined;
	placeholder: string | undefined;
	onType: (value: number | undefined) => void;
}) {
	const id = useId();
	// What is typed over `over`, dropped once the bound is another.
	const [typed, setTyped] = useState<{ text: string; over: typeof value }>();
	if (typed !== undefined && typed.over !== value) setTyped(undefined);
	const text = typed?.text.trim();
	const invalid =
		text !== undefined && text !== "" && readNumber(text) === undefined;
	const commit = () => {
		if (text === undefined || invalid) return;
		setTyped(undefined);
		const next = readNumber(text);
		if (next !== value) onType(next);
	};
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1">
			<Label htmlFor={id} className="font-normal text-muted-foreground text-xs">
				{label}
			</Label>
			<Input
				id={id}
				autoComplete="off"
				inputMode="text"
				className="tabular-nums"
				placeholder={placeholder}
				aria-invalid={invalid || undefined}
				value={text === undefined ? (value ?? "") : typed?.text}
				onChange={(event) =>
					setTyped({ text: event.target.value, over: value })
				}
				onBlur={commit}
				onKeyDown={(event) => {
					if (event.key === "Enter") commit();
					if (event.key === "Escape") setTyped(undefined);
				}}
			/>
		</div>
	);
}
