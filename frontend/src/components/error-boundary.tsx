import { useLingui } from "@lingui/react/macro";
import { isNotFound } from "@tanstack/react-router";
import { Component, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { TriangleAlertIcon } from "@/ui/icons";

/** Catches a throw while its children draw; a not-found passes on to the router's page. */
export class ErrorBoundary extends Component<
	{
		fallback: (error: unknown, reset: () => void) => ReactNode;
		/** A new value clears a failure, as when what is drawn has changed. */
		resetKey?: unknown;
		children: ReactNode;
	},
	{ error: unknown; failed: boolean }
> {
	state = { error: undefined as unknown, failed: false };

	static getDerivedStateFromError(error: unknown) {
		return { error, failed: true };
	}

	reset = () => this.setState({ error: undefined, failed: false });

	componentDidUpdate(previous: { resetKey?: unknown }) {
		if (this.state.failed && previous.resetKey !== this.props.resetKey)
			this.reset();
	}

	render() {
		if (!this.state.failed) return this.props.children;
		if (isNotFound(this.state.error)) throw this.state.error;
		return this.props.fallback(this.state.error, this.reset);
	}
}

export function ErrorBoundaryFallback({
	title,
	hint,
	error,
	onRetry,
	className,
	children,
}: {
	title: string;
	hint: string;
	error: unknown;
	onRetry: () => void;
	className?: string;
	children?: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<div
			role="alert"
			className={cn(
				"flex size-full min-w-0 flex-col items-center justify-center gap-2 p-4 text-center text-sm",
				className,
			)}
		>
			<TriangleAlertIcon className="size-5 text-foreground-secondary" />
			<p className="font-medium">{title}</p>
			<p className="max-w-120 text-foreground-secondary">{hint}</p>
			<div className="mt-1 flex gap-2">
				<Button variant="outline" size="sm" onClick={onRetry}>
					{t`Try again`}
				</Button>
				{children}
			</div>
			<code className="mt-1 max-w-full break-words font-mono text-foreground-secondary text-xs">
				{error instanceof Error ? error.message : String(error)}
			</code>
		</div>
	);
}
