import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useId } from "react";
import { FileUpIcon, PlusIcon } from "@/ui/icons";

function StartCard({
	icon,
	title,
	body,
	onSelect,
	autoFocus,
}: {
	icon: ReactNode;
	title: string;
	body: string;
	onSelect?: () => void;
	autoFocus?: boolean;
}) {
	const id = useId();
	return (
		<button
			type="button"
			aria-labelledby={`${id}-title`}
			aria-describedby={`${id}-body`}
			disabled={!onSelect}
			onClick={onSelect}
			// biome-ignore lint/a11y/noAutofocus: set only after a delete empties the project and unmounts what had focus.
			autoFocus={autoFocus}
			className="flex min-h-26 w-78 flex-col items-start rounded-xl border bg-card p-4 text-start transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-45 disabled:hover:bg-card"
		>
			<span className="text-foreground-secondary [&>svg]:size-5">{icon}</span>
			<span id={`${id}-title`} className="mt-3 text-sm font-semibold">
				{title}
			</span>
			<span
				id={`${id}-body`}
				className="mt-1 text-sm text-foreground-secondary"
			>
				{body}
			</span>
		</button>
	);
}

export function StartCards({
	onImport,
	onBlank,
	heading = true,
	autoFocus,
}: {
	onImport?: () => void;
	onBlank?: () => void;
	heading?: boolean;
	autoFocus?: boolean;
}) {
	const { t } = useLingui();
	return (
		<div>
			{heading && (
				<h2 className="mb-4 text-lg font-semibold">{t`Build your first network`}</h2>
			)}
			<div className="flex flex-wrap gap-3">
				<StartCard
					icon={<FileUpIcon strokeWidth={1.5} />}
					title={t`Import a network`}
					body={t`.nc file`}
					onSelect={onImport}
					autoFocus={autoFocus}
				/>
				<StartCard
					icon={<PlusIcon strokeWidth={1.5} />}
					title={t`Blank network`}
					body={t`Empty network`}
					onSelect={onBlank}
				/>
			</div>
		</div>
	);
}
