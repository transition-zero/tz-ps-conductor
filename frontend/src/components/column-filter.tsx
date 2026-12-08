import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";

/** A toolbar's chip for each filtered column, and Clear all for more than one. */
export function ColumnFilterChips({
	chips,
	onRemove,
	onClear,
	onEmptied,
}: {
	chips: readonly { key: string; label: string; text: string }[];
	onRemove: (key: string) => void;
	onClear: () => void;
	// The last chip has gone, and focus with it.
	onEmptied: () => void;
}) {
	const { t } = useLingui();
	if (chips.length === 0) return null;
	return (
		<div
			data-slot="column-filters"
			className="no-scrollbar scroll-fade-x flex min-w-24 items-center gap-1.5 overflow-x-auto"
		>
			<ul
				aria-label={t`Column filters`}
				className="flex shrink-0 items-center gap-1.5"
			>
				{chips.map(({ key, label, text }) => (
					<li
						key={key}
						className="flex h-7 max-w-64 shrink-0 items-center gap-1.5 rounded-full border border-brand/40 bg-brand/10 ps-3 pe-1 text-sm"
					>
						<span className="truncate font-medium">{label}</span>
						<span
							title={text}
							className="min-w-0 truncate text-foreground-secondary"
						>
							{text}
						</span>
						<button
							type="button"
							aria-label={t`Remove the ${label} filter`}
							onClick={(event) => {
								const chip = event.currentTarget.closest("li");
								const next =
									chip?.nextElementSibling ?? chip?.previousElementSibling;
								next?.querySelector("button")?.focus();
								onRemove(key);
								if (!next) onEmptied();
							}}
							className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
						>
							<XIcon className="size-3" />
						</button>
					</li>
				))}
			</ul>
			{chips.length > 1 && (
				<Button
					variant="ghost"
					size="sm"
					onClick={() => {
						onClear();
						onEmptied();
					}}
				>
					{t`Clear all`}
				</Button>
			)}
		</div>
	);
}
