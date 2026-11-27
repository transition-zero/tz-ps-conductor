import { cn } from "@/lib/utils";

export function TrayRow({
	icon,
	title,
	note,
	children,
	action,
	className,
}: {
	icon: React.ReactNode;
	title: string;
	note?: string;
	children: React.ReactNode;
	action?: React.ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("flex gap-3 px-4 py-3", className)}>
			<span className="mt-0.5 shrink-0 [&_svg]:size-4">{icon}</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
				<div className="flex items-baseline gap-2">
					<span className="truncate text-sm font-medium" title={title}>
						{title}
					</span>
					{note && (
						<span className="truncate text-muted-foreground">{note}</span>
					)}
				</div>
				{children}
			</div>
			{action && (
				<div className="flex shrink-0 gap-1 self-center">{action}</div>
			)}
		</div>
	);
}
