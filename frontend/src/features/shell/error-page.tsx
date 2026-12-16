import { useLingui } from "@lingui/react/macro";
import {
	type ErrorComponentProps,
	isNotFound,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { problemSlug } from "@/features/product-tips/problem-slug";
import { trackSettled } from "@/features/product-tips/track-settled";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { CustomBrokenBulb, RefreshCwIcon, RotateCcwIcon } from "@/ui/icons";

function Layout({
	title,
	description,
	error,
	className,
	children,
}: {
	title: string;
	description: string;
	error?: unknown;
	className?: string;
	children: ReactNode;
}) {
	const problem = problemOf(error);
	const message =
		problem?.detail ?? (error instanceof Error ? error.message : undefined);
	const slug = problemSlug(problem?.type);
	useEffect(() => {
		if (slug !== undefined) trackSettled("error_shown", { type: slug });
	}, [slug]);
	return (
		<Empty role="alert" className={className}>
			<EmptyHeader className="max-w-lg">
				<EmptyMedia>
					<span className="p-2 text-foreground-faint">
						<CustomBrokenBulb />
					</span>
				</EmptyMedia>
				<EmptyTitle className="text-3xl font-semibold">
					<h1>{title}</h1>
				</EmptyTitle>
				<EmptyDescription className="text-base text-foreground-secondary">
					{description}
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent className="flex-row justify-center">
				{children}
			</EmptyContent>
			{message && (
				<code className="max-w-xl break-words font-mono text-foreground-secondary text-xs">
					{message}
				</code>
			)}
		</Empty>
	);
}

function Reload() {
	const { t } = useLingui();
	return (
		<Button size="lg" onClick={() => window.location.reload()}>
			<RefreshCwIcon />
			{t`Reload`}
		</Button>
	);
}

/** A route that fails, drawn in the shell's content area so the header and tabs keep working. */
export function ErrorPage({ error }: ErrorComponentProps) {
	// The route's boundary draws this for a not-found too, which belongs to the shell's page.
	if (isNotFound(error)) throw error;
	const { t } = useLingui();
	const router = useRouter();
	return (
		<Layout
			title={t`This page could not be loaded`}
			description={t`Your drafts are kept, and the rest of Conductor still works.`}
			error={error}
		>
			<Button size="lg" onClick={() => void router.invalidate()}>
				<RotateCcwIcon />
				{t`Try again`}
			</Button>
			<Link
				to="/"
				className={cn(
					buttonVariants({ variant: "outline", size: "lg" }),
					"bg-card",
				)}
			>
				{t`Go to Home`}
			</Link>
		</Layout>
	);
}

export function ErrorPageWindow({ error }: ErrorComponentProps) {
	if (isNotFound(error)) throw error;
	const { t } = useLingui();
	return (
		<div className="flex min-h-svh flex-col">
			<div className="flex h-12 shrink-0 items-center border-b border-border/55 bg-card px-4 font-medium text-sm">
				{t`Conductor`}
			</div>
			<Layout
				title={t`Conductor ran into a problem`}
				description={t`Part of the app itself broke, so this window can't carry on. Your drafts are kept and come back when you reload.`}
				error={error}
				className="flex-1"
			>
				<Reload />
			</Layout>
		</div>
	);
}

/** A code file failed to load, most likely because the server has a newer build. */
export function ErrorPageCodeLoad() {
	const { t } = useLingui();
	// Above z-50: the chart editor and dialogs are portalled to the body, outside the inert app.
	return (
		<Layout
			title={t`Part of Conductor couldn't be loaded`}
			description={t`Reload to continue. Your drafts are kept.`}
			className="fixed inset-0 z-60 bg-background"
		>
			<Reload />
		</Layout>
	);
}
