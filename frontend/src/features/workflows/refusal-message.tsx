/** A refusal in the server's words, each quoted name or expression set in monospace. */
export function RefusalMessage({ message }: { message: string }) {
	const parts = message.split(/('[^']*')/);
	let at = 0;
	return (
		<>
			{parts.map((part) => {
				const key = at;
				at += part.length;
				return part.startsWith("'") && part.endsWith("'") && part.length > 1 ? (
					<code key={key} className="font-mono text-foreground">
						{part.slice(1, -1)}
					</code>
				) : (
					<span key={key}>{part}</span>
				);
			})}
		</>
	);
}
