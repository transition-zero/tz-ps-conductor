import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Badge } from "@/ui/badge";
import { ArrowLeftIcon, XIcon } from "@/ui/icons";

export function PanelHeader({
	glyph,
	title,
	savedAs,
	subtitle,
	tag,
	typeName,
	headingId,
	onClose,
	closeContainer,
	closeDisabled,
	onBack,
}: {
	glyph: string;
	title: string;
	savedAs?: string;
	subtitle?: string;
	tag?: ReactNode;
	typeName: string;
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
						<ComponentGlyph glyph={glyph} className="size-4" />
						<h2 id={headingId} className="truncate text-base font-semibold">
							{title}
						</h2>
						<Badge variant="secondary">{typeName}</Badge>
						{tag}
					</div>
					{subtitle !== undefined ? (
						<p className="truncate ps-6 text-foreground-secondary text-xs">
							{subtitle}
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
	);
}
