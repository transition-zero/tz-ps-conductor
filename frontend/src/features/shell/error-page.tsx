import { useLingui } from "@lingui/react/macro";
import {
	type ErrorComponentProps,
	isNotFound,
	Link,
	useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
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
	icon = <CustomBrokenBulb />,
	className,
	children,
}: {
	title: string;
	description: string;
	error?: unknown;
	icon?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	return (
		<Empty role="alert" className={className}>
			<EmptyHeader className="max-w-lg">
				<EmptyMedia>
					<span className="p-2 text-foreground-faint">{icon}</span>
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
			{error !== undefined && (
				<code className="max-w-xl break-words font-mono text-foreground-secondary text-xs">
					{problemOf(error)?.detail ??
						(error instanceof Error ? error.message : String(error))}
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

/** The shell itself fails, so nothing of it is drawn. */
export function ErrorPageWindow({ error }: ErrorComponentProps) {
	if (isNotFound(error)) throw error;
	const { t } = useLingui();
	return (
		<Layout
			title={t`Conductor ran into a problem`}
			description={t`Part of the app itself broke, so this window can't carry on. Your drafts are kept and come back when you reload.`}
			error={error}
			className="min-h-svh"
		>
			<Reload />
		</Layout>
	);
}

/** A code file failed to load, most likely because the server has a newer build. */
export function ErrorPageCodeLoad() {
	const { t } = useLingui();
	return (
		<Layout
			title={t`Part of Conductor couldn't be loaded`}
			description={t`Reload to continue. Your drafts are kept.`}
			icon={<RefreshCwIcon className="size-7 text-brand" />}
			className="min-h-svh"
		>
			<Reload />
		</Layout>
	);
}
