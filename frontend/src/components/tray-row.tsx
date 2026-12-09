import { useLingui } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

export type TrayTone =
	| "queued"
	| "running"
	| "succeeded"
	| "failed"
	| "cancelled"
	| "lost";

const DOT: Record<TrayTone, string> = {
	queued: "bg-warning/70 motion-safe:animate-pulse",
	running: "bg-warning motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
	lost: "bg-warning",
};

export function TrayRow({
	tone,
	title,
	note,
	when,
	children,
	action,
	onDismiss,
}: {
	tone: TrayTone;
	title: string;
	note?: string;
	when?: string;
	children: React.ReactNode;
	action?: React.ReactNode;
	onDismiss?: () => void;
}) {
	const { t } = useLingui();
	return (
		<div className="group/tray-row flex gap-3 rounded-md px-2.5 py-2 hover:bg-muted/60">
			{/* h-5 is the title's line box, so the dot sits on its centre. */}
			<span className="flex h-5 shrink-0 items-center">
				<span aria-hidden className={cn("size-2 rounded-full", DOT[tone])} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-muted-foreground">
				<div className="flex items-baseline gap-2">
					<span
						className="truncate text-sm font-medium text-foreground"
						title={title}
					>
						{title}
					</span>
					{note && <span className="truncate">{note}</span>}
					{when && (
						<span className="ms-auto shrink-0 tabular-nums">{when}</span>
					)}
				</div>
				{children}
			</div>
			{(action || onDismiss) && (
				<div className="flex shrink-0 items-center gap-0.5 self-center">
					{action}
					{onDismiss && (
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t`Dismiss`}
							title={t`Dismiss`}
							className="text-muted-foreground opacity-0 group-hover/tray-row:opacity-100 focus-visible:opacity-100"
							onClick={onDismiss}
						>
							<XIcon />
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
