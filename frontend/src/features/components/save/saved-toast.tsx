import type { RemovedComponent } from "@tz-ps-conductor/sdk/generated/model/removedComponent";
import type { WriteWarning } from "@tz-ps-conductor/sdk/generated/model/writeWarning";
import { toast } from "sonner";
import { formatCount, plural } from "#/lib/format-number";
import { type Draft, type EntryKey, entryId } from "../draft/draft";
import { type TypeNames, typeNameOf } from "../type-label";

// What the save removed against what the draft's previews listed: a cascade the
// draft changed after its preview can take more or fewer.
export function removedDifference(
	draft: Draft,
	removed: readonly RemovedComponent[],
	typeNames: TypeNames,
): string[] {
	const previewed = draft.entries.flatMap((entry) =>
		entry.op !== "delete"
			? []
			: [entry, ...(entry.cascade ? entry.referrers : [])],
	);
	const previewedIds = new Set(previewed.map(entryId));
	const removedIds = new Set(removed.map(entryId));
	const label = (components: readonly EntryKey[]) =>
		components
			.map(({ type, name }) => `${typeNameOf(typeNames, type)} ${name}`)
			.join(", ");
	const extra = removed.filter(
		(component) => !previewedIds.has(entryId(component)),
	);
	const missing = previewed.filter(
		(component) => !removedIds.has(entryId(component)),
	);
	return [
		...(extra.length > 0 ? [`Also removed: ${label(extra)}.`] : []),
		...(missing.length > 0 ? [`Not removed: ${label(missing)}.`] : []),
	];
}

const SHOWN_WARNINGS = 5;

export function toastSaved(
	versionName: string | undefined,
	warnings: readonly WriteWarning[],
	removed: readonly string[],
) {
	const saved =
		versionName === undefined ? "Saved a new version" : `Saved ${versionName}`;
	if (warnings.length === 0 && removed.length === 0) {
		toast.success(`${saved}.`);
		return;
	}
	toast.success(
		warnings.length === 0
			? `${saved}.`
			: `${saved} · ${plural(warnings.length, "warning")}.`,
		{
			duration: 15_000,
			description: (
				<div className="flex flex-col gap-1">
					{removed.map((line) => (
						<p key={line}>{line}</p>
					))}
					{warnings.length > 0 && (
						<ul className="list-disc ps-4">
							{warnings.slice(0, SHOWN_WARNINGS).map((warning) => (
								<li key={`${warning.location}-${warning.message}`}>
									{warning.location}: {warning.message}
								</li>
							))}
							{warnings.length > SHOWN_WARNINGS && (
								<li>
									and {formatCount(warnings.length - SHOWN_WARNINGS)} more
								</li>
							)}
						</ul>
					)}
				</div>
			),
		},
	);
}
