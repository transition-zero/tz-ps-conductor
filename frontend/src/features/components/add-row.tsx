import { useLingui } from "@lingui/react/macro";
import type { TypeNoun } from "@/features/components/use-range-writes";
import { PlusIcon } from "@/ui/icons";

export function AddRow({ noun, onAdd }: { noun: TypeNoun; onAdd: () => void }) {
	const { t } = useLingui();
	return (
		<button
			type="button"
			onClick={onAdd}
			// -my-px puts its lines on the grid's last line and under the card's own border.
			className="relative -my-px flex h-8.5 w-full shrink-0 items-center justify-start gap-1.5 border-y px-2.5 text-primary text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
		>
			<PlusIcon className="size-3.5" />
			{/^[aeiou]/i.test(noun.one)
				? t`Add an ${noun.one}`
				: t`Add a ${noun.one}`}
		</button>
	);
}
