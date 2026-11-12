import { useLingui } from "@lingui/react/macro";
import { createContext, type ReactNode, useContext, useId } from "react";
import { problemDetail } from "@/lib/errors";
import { cn } from "@/lib/utils";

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

export function HomeSectionError({ error }: { error: unknown }) {
	const { t } = useLingui();
	return (
		<p className="text-sm text-destructive">
			{problemDetail(error) ?? t`Could not load this section.`}
		</p>
	);
}
