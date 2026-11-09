import type { RemovedComponent } from "@tz-ps-composer/sdk/generated/model/removedComponent";
import type { WriteWarning } from "@tz-ps-composer/sdk/generated/model/writeWarning";
import { toast } from "sonner";
import type { FollowingSave } from "#/features/series/series-draft-save";
import { plural } from "#/lib/format-number";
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
							{warnings.map((warning) => (
								<li key={`${warning.location}-${warning.message}`}>
									{warning.location}: {warning.message}
								</li>
							))}
						</ul>
					)}
				</div>
			),
		},
	);
}

export function toastFollowing(
	following: FollowingSave,
	versionName: string | undefined,
) {
	if (following.kind === "saved") {
		const series = plural(following.count, "series", "series");
		toast.success(
			versionName === undefined
				? `Saved ${series} as a new version.`
				: `Saved ${series} as ${versionName}.`,
		);
	} else if (following.kind === "kept") {
		toast.warning("The series draft was not saved.", {
			duration: 15_000,
			description: `${following.reason} Its edits are kept, with their own Save bar on the series page.`,
		});
	}
}
