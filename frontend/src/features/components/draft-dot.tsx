export function DraftDot() {
	return (
		<>
			<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
			<span className="sr-only">, unsaved changes</span>
		</>
	);
}
