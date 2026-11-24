import { useLingui } from "@lingui/react/macro";
import { TooltipButton } from "@/components/tooltip-button";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Badge } from "@/ui/badge";
import { XIcon } from "@/ui/icons";

export function PanelHeader({
	glyph,
	title,
	typeName,
	headingId,
	onClose,
	closeContainer,
	closeDisabled,
}: {
	glyph: string;
	title: string;
	typeName: string;
	headingId: string;
	onClose: (() => void) | undefined;
	closeContainer?: HTMLElement;
	closeDisabled?: boolean;
}) {
	const { t } = useLingui();
	return (
		<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
			<div className="flex min-w-0 items-center gap-2">
				<ComponentGlyph glyph={glyph} className="size-4" />
				<h2 id={headingId} className="truncate text-base font-semibold">
					{title}
				</h2>
				<Badge variant="secondary">{typeName}</Badge>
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
