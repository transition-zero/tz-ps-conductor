import type { ReactNode } from "react";

/** A card in the Output tab that says why it shows no output, as mockup 14 draws it. */
export function WorkflowOutputNotice({
	title,
	children,
}: {
	title: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="overflow-hidden rounded-xl border bg-card">
			<h2 className="flex items-baseline gap-1.5 border-b px-4 py-3 text-sm">
				{title}
			</h2>
			<div className="grid gap-2 px-4 py-3.5 text-sm">{children}</div>
		</section>
	);
}
