import { useLingui } from "@lingui/react/macro";
import { createContext, type ReactNode, useContext, useId } from "react";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { CircleAlertIcon } from "@/ui/icons";

const HeadingId = createContext<string | undefined>(undefined);

export function HomeSection({ children }: { children: ReactNode }) {
	const heading = useId();
	return (
		<HeadingId value={heading}>
			<section aria-labelledby={heading} className="flex flex-col gap-3">
				{children}
			</section>
		</HeadingId>
	);
}

export function HomeSectionHeader({ children }: { children: ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-4">{children}</div>
	);
}

export function HomeSectionTitle({ children }: { children: ReactNode }) {
	return (
		<h2 id={useContext(HeadingId)} className="text-base font-semibold">
			{children}
		</h2>
	);
}

export function HomeSectionContent({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return <div className={cn("grid gap-3", className)}>{children}</div>;
}

export function HomeSectionError({
	title,
	error,
	onRetry,
}: {
	title: string;
	error: unknown;
	onRetry: () => void;
}) {
	const { t } = useLingui();
	const detail = problemOf(error)?.detail;
	return (
		<div
			role="alert"
			className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-destructive text-sm"
		>
			<CircleAlertIcon className="size-4 shrink-0" />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<p className="font-semibold">{title}</p>
				{detail && <p>{detail}</p>}
			</div>
			<Button variant="outline" size="sm" onClick={onRetry}>
				{t`Try again`}
			</Button>
		</div>
	);
}
