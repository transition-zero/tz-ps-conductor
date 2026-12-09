import { useLingui } from "@lingui/react/macro";
import { PlusIcon } from "@/ui/icons";

export function AddRow({
	label,
	onAdd,
}: {
	label?: string;
	onAdd: () => void;
}) {
	const { t } = useLingui();
	return (
		<button
			type="button"
			onClick={onAdd}
			// -mb-px hides the line under the card's own border once the rows fill it.
			className="-mb-px flex h-8.5 w-full shrink-0 items-center justify-start gap-1.5 border-b px-2.5 text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
		>
			<PlusIcon className="size-3.5" />
			{label ?? t`Add a row`}
		</button>
	);
}
