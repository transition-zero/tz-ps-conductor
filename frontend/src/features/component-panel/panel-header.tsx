import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, XIcon } from "@/ui/icons";

export function PanelHeader({
	glyph,
	title,
	savedAs,
	subtitle,
	subtitleEnd,
	tag,
	actions,
	headingId,
	onClose,
	closeContainer,
	closeDisabled,
	onBack,
}: {
	glyph?: string;
	title: string;
	savedAs?: string;
	subtitle?: string;
	// Kept whole after `subtitle`, which truncates instead.
	subtitleEnd?: string;
	tag?: ReactNode;
	actions?: ReactNode;
	headingId: string;
	onClose: (() => void) | undefined;
	closeContainer?: HTMLElement;
	closeDisabled?: boolean;
	onBack?: () => void;
}) {
	const { t } = useLingui();
	return (
		<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
			<div className="flex min-w-0 items-center gap-1">
				{onBack !== undefined && (
					<TooltipButton
						type="button"
						variant="ghost"
						size="icon-sm"
						label={t`Back`}
						side="bottom"
						onClick={onBack}
					>
						<ArrowLeftIcon />
					</TooltipButton>
				)}
				<div className="flex min-w-0 flex-col">
					<div className="flex min-w-0 items-center gap-2">
						{glyph !== undefined && (
							<ComponentGlyph glyph={glyph} className="size-4" />
						)}
						<h2 id={headingId} className="truncate text-base font-semibold">
							{title}
						</h2>
						{tag}
					</div>
					{subtitle !== undefined ? (
						<p
							className={cn(
								"flex min-w-0 text-foreground-secondary text-xs",
								glyph !== undefined && "ps-6",
							)}
						>
							<span className="truncate">{subtitle}</span>
							{subtitleEnd !== undefined && (
								<span className="shrink-0 whitespace-pre">{` · ${subtitleEnd}`}</span>
							)}
						</p>
					) : (
						savedAs !== undefined && (
							<p className="truncate ps-6 text-foreground-secondary text-xs">
								{t`Saved as ${savedAs}`}
							</p>
						)
					)}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{actions}
				{onClose !== undefined && (
					<TooltipButton
						type="button"
						variant="ghost"
						size="icon-sm"
						label={t`Close`}
						side="left"
						container={closeContainer}
						disabled={closeDisabled}
						onClick={onClose}
					>
						<XIcon />
					</TooltipButton>
				)}
			</div>
		</div>
	);
}
