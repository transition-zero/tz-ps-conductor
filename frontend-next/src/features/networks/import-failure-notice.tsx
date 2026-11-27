import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { ImportMessageList } from "@/features/networks/import-message-list";
import { useImportFailureWords } from "@/features/networks/use-import-failure-words";
import { CopyButton } from "@/features/solve/copy-button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon } from "@/ui/icons";

// Each place the file was refused at, or the server's text with a Copy when it named
// none.
function ImportFailureNoticeReason({ imported }: { imported: NetworkImport }) {
	const { t } = useLingui();
	const words = useImportFailureWords();
	if (imported.problems.length > 0) {
		return <ImportMessageList messages={imported.problems} />;
	}
	const text = imported.error;
	return (
		<>
			<p className="wrap-anywhere whitespace-pre-wrap">{text ?? words}</p>
			{text !== null && text !== undefined && (
				<CopyButton text={text} label={t`Copy the error`} />
			)}
		</>
	);
}

/**
 * The warnings the import kept sit in a part that starts closed. It carries no
 * `role="alert"`: a toast root has a role of its own, which would announce it twice.
 */
export function ImportFailureNotice({ imported }: { imported: NetworkImport }) {
	const { t } = useLingui();
	const { warnings } = imported;
	return (
		<div className="flex min-w-0 flex-col items-start gap-1.5">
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
