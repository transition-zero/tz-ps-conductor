import { useLingui } from "@lingui/react/macro";
import { PlusIcon } from "@/ui/icons";

export function AddRow({ onAdd }: { onAdd: () => void }) {
	const { t } = useLingui();
	return (
		<div className="group/add flex h-8.5 shrink-0 items-center border-b hover:bg-accent">
			<button
				type="button"
				onClick={onAdd}
				className="flex h-full items-center gap-1.5 px-2.5 text-muted-foreground text-sm outline-none group-hover/add:text-foreground focus-visible:text-foreground focus-visible:underline"
			>
				<PlusIcon className="size-3.5" />
				{t`Add row`}
			</button>
		</div>
	);
}
