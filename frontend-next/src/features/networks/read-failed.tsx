import { useLingui } from "@lingui/react/macro";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";

export function ReadFailed({
	title,
	error,
	onRetry,
	className,
}: {
	title?: string;
	error: unknown;
	onRetry: () => void;
	className?: string;
}) {
	const { t } = useLingui();
	return (
		<div
			role="alert"
			className={cn("flex min-w-0 flex-col items-start gap-2", className)}
		>
			{title !== undefined && <p className="font-medium">{title}</p>}
			<p className="text-sm text-foreground-secondary">
				{problemOf(error)?.detail ?? t`Could not load this.`}
			</p>
			<Button variant="outline" size="sm" onClick={onRetry}>
				{t`Try again`}
			</Button>
		</div>
	);
}
