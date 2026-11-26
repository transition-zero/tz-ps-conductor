import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { useId, useState } from "react";
import { CopyButton } from "#/features/runs/copy-button";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import {
	closeImportFailure,
	useShownImportFailure,
} from "./import-failure-opener";
import { ImportMessageList } from "./import-message-list";
import { importFailureWords, technicalDetailWords } from "./network-import";

function Disclosure({
	id,
	label,
	open,
	onToggle,
}: {
	id: string;
	label: string;
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<Button
			id={id}
			type="button"
			variant="link"
			size="sm"
			className="h-auto justify-self-start p-0 text-inherit"
			aria-expanded={open}
			onClick={onToggle}
		>
			{label}
		</Button>
	);
}

export function ImportFailureDetail({ imported }: { imported: NetworkImport }) {
	const warningsId = useId();
	const detailId = useId();
	const [showWarnings, setShowWarnings] = useState(false);
	const [showDetail, setShowDetail] = useState(false);
	const { problems, warnings } = imported;
	const technical = technicalDetailWords(imported);

	return (
		// Not `p` elements: `AlertDescription` puts a bottom margin on every `p` but
		// the last, which would double this grid's gap.
		<div className="grid gap-2">
			<div>{importFailureWords(imported)}</div>
			{problems.length > 0 && <ImportMessageList messages={problems} />}
			{warnings.length > 0 && (
				<div className="grid gap-1 text-warning">
					<Disclosure
						id={warningsId}
						label={plural(warnings.length, "warning")}
						open={showWarnings}
						onToggle={() => setShowWarnings(!showWarnings)}
					/>
					{showWarnings && (
						<ImportMessageList
							messages={warnings}
							dropped={imported.dropped_warnings}
							labelledBy={warningsId}
						/>
					)}
				</div>
			)}
			{technical !== undefined && (
				<div className="grid gap-1">
					<Disclosure
						id={detailId}
						label="Technical detail"
						open={showDetail}
						onToggle={() => setShowDetail(!showDetail)}
					/>
					{showDetail && (
						<>
							<div className="break-words font-mono text-muted-foreground text-xs">
								{technical}
							</div>
							<CopyButton
								text={technical}
								failure="Could not copy the detail."
								className="justify-self-start"
							/>
						</>
					)}
				</div>
			)}
		</div>
	);
}

// The one host of the failure detail, which `showImportFailure` opens from anywhere.
export function ImportFailureHost() {
	const imported = useShownImportFailure();
	return (
		<Dialog
			open={imported !== undefined}
			onOpenChange={(next) => {
				if (!next) {
					closeImportFailure();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl">
				{imported !== undefined && (
					<>
						<DialogHeader>
							<DialogTitle>Could not import {imported.file_name}</DialogTitle>
						</DialogHeader>
						<ImportFailureDetail imported={imported} />
						<DialogFooter>
							<Button type="button" onClick={closeImportFailure}>
								Close
							</Button>
						</DialogFooter>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
