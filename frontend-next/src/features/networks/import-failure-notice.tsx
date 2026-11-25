import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { ImportMessageList } from "@/features/networks/import-message-list";
import { cn } from "@/lib/utils";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon } from "@/ui/icons";

/**
 * Why one import failed: each place in the file it was refused at, or the server's own
 * words when it located none.
 */
export function ImportFailureNoticeReason({
	imported,
}: {
	imported: NetworkImport;
}) {
	const { t } = useLingui();
	return imported.problems.length > 0 ? (
		<ImportMessageList messages={imported.problems} />
	) : (
		<p className="wrap-anywhere whitespace-pre-wrap">
			{imported.error ?? t`The import failed.`}
		</p>
	);
}

/** A failed import's reason, with the warnings it kept in a part that starts closed. */
export function ImportFailureNotice({
	imported,
	className,
}: {
	imported: NetworkImport;
	className?: string;
}) {
	const { t } = useLingui();
	const { warnings } = imported;
	return (
		<div
			role="alert"
			className={cn("flex min-w-0 flex-col items-start gap-1.5", className)}
		>
			<ImportFailureNoticeReason imported={imported} />
			{warnings.length > 0 && (
				<Collapsible className="flex w-full min-w-0 flex-col gap-1 text-warning">
					<CollapsibleTrigger className="group/fold flex items-center gap-1 text-start">
						{t`${plural(warnings.length, { one: "# warning", other: "# warnings" })}`}
						<ChevronUpIcon className="size-3.5 rotate-180 transition-transform group-data-panel-open/fold:rotate-0" />
					</CollapsibleTrigger>
					<CollapsibleContent className="flex min-w-0 flex-col">
						<ImportMessageList
							messages={warnings}
							dropped={imported.dropped_warnings}
						/>
					</CollapsibleContent>
				</Collapsible>
			)}
		</div>
	);
}
