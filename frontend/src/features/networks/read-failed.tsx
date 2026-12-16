import { useLingui } from "@lingui/react/macro";
import { type Ref, useEffect } from "react";
import { problemSlug } from "@/features/product-tips/problem-slug";
import { trackSettled } from "@/features/product-tips/track-settled";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";

export function ReadFailed({
	title,
	error,
	onRetry,
	retryRef,
	className,
}: {
	title?: string;
	error: unknown;
	onRetry: () => void;
	retryRef?: Ref<HTMLButtonElement>;
	className?: string;
}) {
	const { t } = useLingui();
	const problem = problemOf(error);
	const slug = problemSlug(problem?.type);
	useEffect(() => {
		if (slug !== undefined) trackSettled("error_shown", { type: slug });
	}, [slug]);
	return (
		<div
			role="alert"
			className={cn("flex min-w-0 flex-col items-start gap-2", className)}
		>
			{title !== undefined && <p className="font-medium">{title}</p>}
			<p className="text-sm text-foreground-secondary">
				{problem?.detail ?? t`Could not load this.`}
			</p>
			<Button ref={retryRef} variant="outline" size="sm" onClick={onRetry}>
				{t`Try again`}
			</Button>
		</div>
	);
}
