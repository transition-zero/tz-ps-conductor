// The corner mark of a value the draft changes or adds. Its parent is positioned.
export function DraftMark({ label, id }: { label: string; id?: string }) {
	return (
		<>
			<span
				aria-hidden
				data-drafted=""
				className="pointer-events-none absolute end-0 top-0 size-0 border-s-7 border-t-7 border-s-transparent border-t-draft-mark"
			/>
			<span id={id} className="sr-only">
				{label}
			</span>
		</>
	);
}
