import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { shortId } from "@/features/runs/utils";
import { PREVIEW_ROWS } from "@/features/workflows/constants";
import { shownNumber, unboundedAsNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";

// A run's or a version's id, as the API writes it.
const LONG_ID = /^[0-9a-f]{16,}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A step preview's `value`: a field per row, a saved network, a list or one value. */
export function WorkflowOutputValue({
	value,
	isCut,
	className,
}: {
	value: unknown;
	isCut: boolean;
	className?: string;
}) {
	const { t, i18n } = useLingui();
	const plain = (held: unknown): ReactNode => {
		const shown = unboundedAsNumber(held);
		if (shown === null || shown === undefined) return t`—`;
		if (typeof shown === "boolean") return shown ? t`Yes` : t`No`;
		if (typeof shown === "number") return shownNumber(i18n, shown);
		if (typeof shown === "string")
			return LONG_ID.test(shown) ? (
				<span title={shown} className="font-mono">
					{shortId(shown)}
				</span>
			) : (
				shown
			);
		if (Array.isArray(shown)) return chips(shown);
		return JSON.stringify(shown);
	};
	const chips = (items: unknown[]) => {
		const seen = new Map<string, number>();
		return (
			<span className="flex flex-wrap gap-1">
				{items.map((item) => {
					const text = JSON.stringify(item);
					const repeat = seen.get(text) ?? 0;
					seen.set(text, repeat + 1);
					return (
						<span
							key={`${text}#${repeat}`}
							className="rounded-md bg-accent px-1.5 py-0.5 text-xs"
						>
							{/* A list's whole numbers are years or counts, never grouped as thousands. */}
							{typeof item === "number" && Number.isInteger(item)
								? i18n.number(item, { useGrouping: false })
								: plain(item)}
						</span>
					);
				})}
			</span>
		);
	};
	let body: ReactNode;
	if (
		isRecord(value) &&
		typeof value.project === "string" &&
		typeof value.name === "string"
	) {
		const label = `${value.project} / ${value.name}`;
		const className = "font-medium text-brand hover:underline";
		body =
			typeof value.version_id === "string" ? (
				<Link
					to="/projects/$project/networks/$name/versions/$version"
					params={{
						project: value.project,
						name: value.name,
						version: value.version_id,
					}}
					className={className}
				>
					{label}
				</Link>
			) : (
				<Link
					to="/projects/$project/networks/$name"
					params={{ project: value.project, name: value.name }}
					className={className}
				>
					{label}
				</Link>
			);
	} else if (isRecord(value))
		body = (
			<dl className="grid gap-y-1.5">
				{Object.entries(value).map(([name, field]) => (
					<div key={name} className="flex gap-3">
						<dt className="w-36 shrink-0 text-foreground-secondary">
							{name.replaceAll("_", " ")}
						</dt>
						<dd className="min-w-0 break-words">{plain(field)}</dd>
					</div>
				))}
			</dl>
		);
	else if (Array.isArray(value)) body = chips(value);
	else body = plain(value);
	const count = i18n.number(PREVIEW_ROWS);
	return (
		<div className={cn("grid gap-1.5 text-sm tabular-nums", className)}>
			{body}
			{isCut && (
				<p className="text-xs text-foreground-faint">
					{t`Lists are cut to their first ${count} items.`}
				</p>
			)}
		</div>
	);
}
