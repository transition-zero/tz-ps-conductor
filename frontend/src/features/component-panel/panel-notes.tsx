export function PanelNotes({
	notes,
}: {
	notes: readonly string[] | undefined;
}) {
	if (notes === undefined || notes.length === 0) return null;
	return (
		<div className="flex flex-col gap-1 border-b px-4 py-3 text-foreground-secondary text-xs">
			{notes.map((note) => (
				<p key={note}>{note}</p>
			))}
		</div>
	);
}
