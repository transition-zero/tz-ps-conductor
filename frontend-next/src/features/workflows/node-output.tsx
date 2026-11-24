import { useLingui } from "@lingui/react/macro";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import { SMALL_VALUE_CHARS } from "@/features/workflows/constants";
import {
	OutputViewTables,
	OutputViewValue,
} from "@/features/workflows/output-view";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useStepPreview } from "@/features/workflows/use-step-preview";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/ui/icons";

/** A step's output under it: small values open once a run has them, tables on request. */
export function NodeOutput({
	id,
	stepKey,
	status,
	isStale,
	staleFrom,
}: {
	id: string;
	stepKey: string;
	status: NodeStatus | undefined;
	isStale: boolean;
	staleFrom: string | undefined;
}) {
	const { t } = useLingui();
	const chosen = useEditorStore((state) => state.outputs[id]);
	const { data: preview } = useStepPreview(stepKey, status);
	if (preview === undefined) return null;
	const hasValue = preview.value !== null && preview.value !== undefined;
	const isSmall =
		hasValue && JSON.stringify(preview.value).length <= SMALL_VALUE_CHARS;
	// Hiding the tables leaves a small value; the Output action opens a large one too.
	const showsValue = isSmall || chosen === true;
	const showsTables = chosen === true;
	const tableCount = preview.tables.length;
	if (!(showsValue && hasValue) && !showsTables) return null;
	const toggle = () =>
		useEditorStore.setState((state) => ({
			outputs: { ...state.outputs, [id]: !showsTables },
		}));
	return (
		<div
			className={cn(
				"ms-4 mt-1.5 w-fit max-w-2xl min-w-64 overflow-hidden rounded-lg border bg-card shadow-xs animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none",
				isStale && "opacity-75",
			)}
		>
			<div className="flex items-center gap-2 border-b px-2.5 py-1 text-xs text-foreground-faint">
				<span className="font-mono">{stepKey}</span>
				{isStale && staleFrom !== undefined && (
					<span className="text-warning-text">{t`before your edit to ${staleFrom}`}</span>
				)}
				<span className="grow" />
				{tableCount > 0 && (
					<button
						type="button"
						aria-expanded={showsTables}
						onClick={toggle}
						className="inline-flex items-center gap-1 rounded-sm px-1 hover:bg-accent hover:text-foreground"
					>
						{showsTables ? t`Hide tables` : t`Tables · ${tableCount}`}
						<ChevronDownIcon
							className={cn(
								"size-3 transition-transform motion-reduce:transition-none",
								showsTables && "rotate-180",
							)}
						/>
					</button>
				)}
			</div>
			{showsValue && hasValue && (
				<OutputViewValue value={preview.value} className="px-2.5 py-2" />
			)}
			{showsTables && (
				<OutputViewTables preview={preview} rows={5} className="p-2" />
			)}
		</div>
	);
}
