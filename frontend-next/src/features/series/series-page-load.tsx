import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useState } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import { createBindingOf } from "@/features/drafts/store";
import { LoadSeriesDialog } from "@/features/series/load-series-dialog";
import { useSeriesValues } from "@/features/series/use-series-values";

export interface SeriesPageLoadProps {
	project: string;
	network: string;
	version: string;
	type: string;
	field: FieldDescription;
	// The one component the page's filters leave.
	row: DraftRow;
	savedSteps: number | undefined;
	timesteps: readonly string[];
	// A file dropped on the page, which Load CSV opens with.
	file: File;
	// Takes the file back where the panel's Load would be off for the component.
	onRefuse: (file: File) => void;
	onClose: () => void;
}

/** The series panel's Load CSV, for the one component a filtered full page shows. */
export function SeriesPageLoad({
	project,
	network,
	version,
	type,
	field,
	row,
	savedSteps,
	timesteps,
	file,
	onRefuse,
	onClose,
}: SeriesPageLoadProps) {
	const { record, address, fallback, labels, compatible, kept, shown } =
		useSeriesValues({
			project,
			network,
			version,
			type,
			field,
			row,
			savedSteps,
			timesteps,
			readOnly: false,
		});
	const binding = createBindingOf(record, type, row.key);
	// The create the component had when the file came: the load is bound to it, and the
	// dialog goes when another tab replaces it.
	const [createId] = useState(binding);
	const writable = compatible && kept;
	const refused = labels !== undefined && !writable;
	useEffect(() => {
		if (refused) onRefuse(file);
	}, [refused, onRefuse, file]);
	const open = labels !== undefined && writable && createId === binding;
	useEffect(() => {
		if (labels !== undefined && writable && !open) onClose();
	}, [labels, writable, open, onClose]);

	return (
		labels !== undefined && (
			<LoadSeriesDialog
				open={open}
				onOpenChange={(next) => {
					if (!next) onClose();
				}}
				project={project}
				network={network}
				version={version}
				address={address}
				createId={createId}
				unit={field.unit}
				timesteps={labels}
				held={shown?.length}
				fallback={fallback}
				file={file}
			/>
		)
	);
}
