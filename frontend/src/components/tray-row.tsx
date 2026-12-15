import { useLingui } from "@lingui/react/macro";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import { XIcon } from "@/ui/icons";

export function TrayRow({
	icon,
	title,
	note,
	children,
	action,
	onDismiss,
	failed = false,
}: {
	icon: React.ReactNode;
	title: string;
	note?: string;
	children: React.ReactNode;
	action?: React.ReactNode;
	onDismiss?: () => void;
	failed?: boolean;
}) {
	const { t } = useLingui();
	return (
		<div
			className={cn(
				"flex items-center gap-1 rounded-xl pe-2",
				failed && "bg-destructive/6",
			)}
		>
			<div className="flex min-w-0 flex-1 gap-3 py-3 ps-3.5 pe-2">
				{/* pt-0.75 sets the icon on the title's centre. */}
				<span className="flex shrink-0 self-start pt-0.75 [&_svg]:size-4">
					{icon}
				</span>
				<div className="flex min-w-0 flex-1 flex-col text-xs leading-4.5 text-muted-foreground">
					<div className="flex items-baseline gap-2">
						<span
							className="max-w-full shrink-0 truncate text-sm leading-5 font-medium text-foreground"
							title={title}
						>
							{title}
						</span>
						{note && <span className="truncate">{note}</span>}
					</div>
					{children}
				</div>
			</div>
			{(action || onDismiss) && (
				<div className="flex shrink-0 items-center gap-0.5">
					{action}
					{onDismiss && (
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t`Dismiss`}
							title={t`Dismiss`}
							className="text-muted-foreground hover:text-foreground"
							onClick={onDismiss}
						>
							<XIcon className="size-3.5" />
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/** The classes of a row's quiet action, for a link that cannot be a `TrayRowAction`. */
export const trayRowActionClassName = cn(
	buttonVariants({ variant: "ghost", size: "sm" }),
	"px-2 font-medium text-foreground-secondary hover:text-foreground",
);

export function TrayRowAction({
	className,
	...props
}: React.ComponentProps<typeof Button>) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn(trayRowActionClassName, className)}
			{...props}
		/>
	);
}

export function TrayRowSpinner() {
	return (
		<span
			aria-hidden
			className="m-px inline-block size-3.5 animate-spin rounded-full border-2 border-brand border-e-transparent"
		/>
	);
}
