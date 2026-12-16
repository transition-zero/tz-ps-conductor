import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef } from "react";
import { PopupContainer } from "@/components/popup-container";
import { GridBesidePanel } from "@/features/components/grid-beside-panel";
import { trackSettled } from "@/features/product-tips/track-settled";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	ArrowLeftIcon,
	CheckIcon,
	PlusIcon,
	SlidersHorizontal,
} from "@/ui/icons";

const PANEL_WIDTH = 416;

export interface CardEditorProps {
	dashboardName: string;
	/** The card's title, after its type where it has one. */
	heading: string;
	saveState: ReactNode;
	panelHidden: boolean;
	/** Left out for a card that has no settings. */
	onShowPanel?: () => void;
	onClose: (via: "exit_bar" | "escape") => void;
	card: ReactNode;
	/** Where the card's settings go, given an element to render them into. */
	panel: (into: HTMLElement | null) => void;
	/**
	 * A card not yet on the dashboard: Cancel and Add take the place of the save state
	 * and Done, and Add is disabled while `onAdd` is left out.
	 */
	adding?: { onAdd?: () => void };
}

/**
 * A card in full view, its settings in a resizable panel beside it, over the whole
 * window. The dashboard stays mounted below it, so closing returns to where it was.
 */
export function CardEditor({
	dashboardName,
	heading,
	saveState,
	panelHidden,
	onShowPanel,
	onClose,
	card,
	panel,
	adding,
}: CardEditorProps) {
	const { t } = useLingui();
	useEffect(() => {
		// A popup over the editor takes its own Escape first.
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (
				event.target instanceof Element &&
				event.target.closest(
					"[role=listbox], [role=menu], [role=dialog], .ag-popup",
				)
			)
				return;
			onClose("escape");
		};
		window.addEventListener("keydown", onEscape);
		return () => window.removeEventListener("keydown", onEscape);
	}, [onClose]);
	// The dashboard below turns inert, so focus moves in; the panel's first field takes
	// it once the panel opens.
	const done = useRef<HTMLButtonElement>(null);
	const editor = useRef<HTMLElement>(null);
	useEffect(() => {
		done.current?.focus();
	}, []);
	useEffect(() => {
		const root = document.documentElement;
		const before = root.style.overflow;
		root.style.overflow = "hidden";
		return () => {
			root.style.overflow = before;
		};
	}, []);
	return (
		<section
			ref={editor}
			aria-label={heading}
			className="fixed inset-0 z-50 flex flex-col bg-background"
		>
			<div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 px-3 py-1.5">
				<Button variant="ghost" onClick={() => onClose("exit_bar")}>
					<ArrowLeftIcon />
					{dashboardName}
				</Button>
				<span aria-hidden className="h-5 w-px bg-border" />
				<h1 className="min-w-0 flex-1 truncate px-1 font-medium text-sm">
					{heading}
				</h1>
				{!adding && (
					<span className="text-muted-foreground text-xs max-sm:hidden">
						{saveState}
					</span>
				)}
				{panelHidden && onShowPanel && (
					<Button variant="outline" onClick={onShowPanel}>
						<SlidersHorizontal />
						{t`Customise`}
					</Button>
				)}
				{adding ? (
					<>
						<Button
							ref={done}
							variant="outline"
							onClick={() => onClose("exit_bar")}
						>
							{t`Cancel`}
						</Button>
						<Button disabled={!adding.onAdd} onClick={adding.onAdd}>
							<PlusIcon />
							{t`Add to ${dashboardName}`}
						</Button>
					</>
				) : (
					<Button ref={done} onClick={() => onClose("exit_bar")}>
						<CheckIcon />
						{t`Done`}
					</Button>
				)}
			</div>
			<div
				className={cn(
					"flex min-h-0 flex-1 px-3 pb-3",
					// max-md is where GridBesidePanel stacks (48rem): the preview keeps a fixed height and the editor scrolls.
					!panelHidden && "max-md:items-start max-md:overflow-y-auto",
				)}
			>
				<GridBesidePanel
					grid={
						<PopupContainer value={editor}>
							<div
								className={cn(
									"flex min-h-0 min-w-0 flex-1",
									!panelHidden && "max-md:h-120 max-md:flex-none",
								)}
							>
								{card}
							</div>
						</PopupContainer>
					}
					panel={
						panelHidden ? null : (
							<aside
								ref={panel}
								aria-label={t`Customise`}
								className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-card max-md:flex-none"
							/>
						)
					}
					panelKey="card-editor"
					initial={PANEL_WIDTH}
					onResized={(reset) =>
						trackSettled("panel_resized", {
							panel: "card_editor",
							reset: reset ? "yes" : "no",
						})
					}
				/>
			</div>
		</section>
	);
}
