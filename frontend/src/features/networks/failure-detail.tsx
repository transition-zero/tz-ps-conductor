import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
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
import { closeFailureDetail, useShownFailure } from "./failure-opener";
import { ImportMessageList } from "./import-message-list";

// What a failed job gives this view, which reads no resource of its own.
export interface FailureView {
	title: string;
	words: string;
	problems: readonly LocatedMessage[];
	warnings?: readonly LocatedMessage[];
	droppedWarnings?: number;
	technical?: string;
	wordsAreTechnical?: boolean;
}

// What a failed job holds, before the one rule below decides what the view shows.
export interface FailureFacts
	extends Omit<FailureView, "technical" | "wordsAreTechnical"> {
	error: string | null | undefined;
}

export function buildFailureView({
	error,
	...facts
}: FailureFacts): FailureView {
	// The server's own text goes in the part that starts closed, and only where it adds
	// to what is already on screen: the problems say the same, and a failure whose own
	// words are that text would show it twice.
	const wordsAreTechnical = error != null && error === facts.words;
	const repeats = facts.problems.length > 0 || wordsAreTechnical;
	return {
		...facts,
		...(!repeats && error != null && { technical: error }),
		...(wordsAreTechnical && { wordsAreTechnical }),
	};
}

export function hasMoreToShow(view: FailureView): boolean {
	return (
		view.problems.length > 0 ||
		(view.warnings ?? []).length > 0 ||
		view.technical !== undefined
	);
}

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

export function FailureDetail({ view }: { view: FailureView }) {
	const warningsId = useId();
	const detailId = useId();
	const [showWarnings, setShowWarnings] = useState(false);
	const [showDetail, setShowDetail] = useState(false);
	const { problems, technical } = view;
	const warnings = view.warnings ?? [];

	return (
		// Not `p` elements: `AlertDescription` puts a bottom margin on every `p` but
		// the last, which would double this grid's gap.
		<div className="grid gap-2">
			<div>{view.words}</div>
			{view.wordsAreTechnical && (
				<CopyButton
					text={view.words}
					failure="Could not copy the detail."
					className="justify-self-start"
				/>
			)}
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
							dropped={view.droppedWarnings}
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

// The one host of the failure detail, which `showFailureDetail` opens from anywhere.
export function FailureDetailHost() {
	const view = useShownFailure();
	return (
		<Dialog
			open={view !== undefined}
			onOpenChange={(next) => {
				if (!next) {
					closeFailureDetail();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl">
				{view !== undefined && (
					<>
						<DialogHeader>
							<DialogTitle>{view.title}</DialogTitle>
						</DialogHeader>
						<FailureDetail view={view} />
						<DialogFooter>
							<Button type="button" onClick={closeFailureDetail}>
								Close
							</Button>
						</DialogFooter>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}
