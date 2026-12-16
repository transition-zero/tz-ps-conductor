import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactElement,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { PopupContainer } from "@/components/popup-container";
import type { DraftRow } from "@/features/drafts/draft";
import { track } from "@/features/product-tips/track";
import { SeriesCard } from "@/features/series/series-card";
import { useSeriesValues } from "@/features/series/use-series-values";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";

export interface SeriesHoverCardContext {
	project: string;
	network: string;
	// The version the grid shows, which the card reads at.
	version: string;
	// Set on an earlier version, which has no draft.
	earlier: boolean;
	// The component type's url token.
	type: string;
	// The time axis at `version`, which a series only the draft holds runs along;
	// undefined while it is read.
	timesteps: readonly string[] | undefined;
	// Why that axis could not be read.
	axisError?: unknown;
	// The solve that wrote the outputs; undefined while it is read, null when unknown.
	run?: string | null;
}

export interface SeriesHoverCardProps {
	context: SeriesHoverCardContext;
	field: FieldDescription;
	row: DraftRow;
	// The series' length at the shown version; undefined for a series only the draft holds.
	savedSteps: number | undefined;
	onOpen: () => void;
	// The chip, which the card opens from on hover and on focus.
	children: ReactElement;
}

const OPEN_DELAY = 350;
// How long after a navigation key a focus on the cell still counts as its doing.
const KEY_FOCUS_MS = 100;
// The keys that move the grid's focus, so only they open a card on focus.
const NAVIGATION = new Set([
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"Tab",
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);

/**
 * Opens a preview of one series from its chip, on hover or on focus, and when the grid's
 * focus reaches the chip's cell; it reads the series only once open.
 */
export function SeriesHoverCard({
	context,
	field,
	row,
	savedSteps,
	onOpen,
	children,
}: SeriesHoverCardProps) {
	const id = useId();
	const container = useContext(PopupContainer);
	const [open, setOpen] = useState(false);
	// The keyboard focus's pending open, which any close cancels.
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const stop = useCallback(() => {
		clearTimeout(timer.current);
		timer.current = undefined;
	}, []);
	const close = useCallback(() => {
		stop();
		setOpen(false);
	}, [stop]);
	const chip = useRef<HTMLAnchorElement | null>(null);
	const dismissed = useRef(false);
	useEffect(() => {
		if (open)
			track("preview_opened", { what: "series_preview", from: "hover" });
	}, [open]);
	useEffect(() => {
		const cell = chip.current?.closest<HTMLElement>("[role=gridcell]");
		if (cell == null) return;
		let keyboardAt = Number.NEGATIVE_INFINITY;
		const grid = cell.closest<HTMLElement>("[role=grid]");
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") stop();
			if (NAVIGATION.has(event.key)) keyboardAt = Date.now();
		};
		const onFocusOut = (event: FocusEvent) => {
			if (!grid?.contains(event.relatedTarget as Node | null))
				keyboardAt = Number.NEGATIVE_INFINITY;
		};
		const onKeyUp = () => {
			keyboardAt = Number.NEGATIVE_INFINITY;
		};
		const onFocus = (event: FocusEvent) => {
			// Focus that a key just moved here; a key that left the grid, or a script that
			// returns focus, does not count.
			if (event.target !== cell || Date.now() - keyboardAt > KEY_FOCUS_MS)
				return;
			stop();
			timer.current = setTimeout(() => setOpen(true), OPEN_DELAY);
		};
		const onBlur = (event: FocusEvent) => {
			if (event.target !== cell) return;
			// A press on the card's title takes the focus there; a closing card drops its click.
			if (
				event.relatedTarget instanceof Element &&
				event.relatedTarget.closest("[data-slot=series-card]") !== null
			)
				return;
			stop();
			setOpen(false);
		};
		grid?.addEventListener("keydown", onKeyDown, true);
		grid?.addEventListener("keyup", onKeyUp, true);
		grid?.addEventListener("focusout", onFocusOut);
		cell.addEventListener("focus", onFocus);
		cell.addEventListener("blur", onBlur);
		return () => {
			stop();
			grid?.removeEventListener("keydown", onKeyDown, true);
			grid?.removeEventListener("keyup", onKeyUp, true);
			grid?.removeEventListener("focusout", onFocusOut);
			cell.removeEventListener("focus", onFocus);
			cell.removeEventListener("blur", onBlur);
		};
	}, [stop]);
	return (
		<HoverCard
			open={open}
			onOpenChange={(next, details) => {
				if (!next) close();
				// Escape on the chip does not cancel the primitive's own pending focus open.
				else if (!(dismissed.current && details.reason === "trigger-focus"))
					setOpen(true);
			}}
			triggerId={id}
		>
			<HoverCardTrigger
				id={id}
				ref={chip}
				delay={OPEN_DELAY}
				render={children}
				onClick={close}
				onKeyDown={(event) => {
					if (event.key === "Escape") dismissed.current = true;
				}}
				onBlur={() => {
					dismissed.current = false;
				}}
			/>
			<HoverCardContent
				container={container}
				side="bottom"
				align="start"
				className="w-70 p-3"
			>
				<FieldSeriesCard
					context={context}
					field={field}
					row={row}
					savedSteps={savedSteps}
					onOpen={() => {
						close();
						onOpen();
					}}
				/>
			</HoverCardContent>
		</HoverCard>
	);
}

function FieldSeriesCard({
	context,
	field,
	row,
	savedSteps,
	onOpen,
}: Omit<SeriesHoverCardProps, "children">) {
	const { t } = useLingui();
	const {
		project,
		network,
		version,
		earlier,
		type,
		timesteps,
		axisError,
		run,
	} = context;
	const {
		axisChanged,
		read,
		record,
		draft,
		applies,
		labels,
		shown,
		statistics,
		chartSeries,
	} = useSeriesValues({
		project,
		network,
		version,
		type,
		field,
		row,
		savedSteps,
		timesteps,
		readOnly: earlier || field.is_output,
		run,
	});
	const stale = draft !== undefined && savedSteps === undefined && !applies;
	const failed =
		read.isError || (savedSteps === undefined && axisError !== undefined);
	const loading =
		!failed &&
		(statistics === undefined ||
			(savedSteps === undefined && record === undefined));
	const name = row.body.name;

	return (
		<SeriesCard
			heading={
				<button
					type="button"
					onClick={(event) => {
						// The card renders inside the grid cell's tree, which a click would reach.
						event.stopPropagation();
						onOpen();
					}}
					className="self-start rounded-sm text-start font-medium text-primary text-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
				>
					{name}
				</button>
			}
			statistics={statistics}
			loading={loading}
			failed={failed}
			notice={
				!stale
					? undefined
					: axisChanged
						? t`Your draft holds this series on another time axis. Move your changes to the latest version to see it.`
						: t`Your draft holds this series on another version. Move your changes to the latest version to see it.`
			}
			chart={
				shown === undefined || labels === undefined
					? null
					: {
							title: t`${field.name} of ${name}`,
							unit: null,
							labels,
							series: chartSeries,
						}
			}
		/>
	);
}
