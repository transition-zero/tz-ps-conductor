export function resolvedColour(variable: string, percent?: number) {
	const probe = document.createElement("span");
	probe.style.color =
		percent === undefined
			? `var(${variable})`
			: `color-mix(in oklab, var(${variable}) ${percent}%, transparent)`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).color;
	probe.remove();
	return colour;
}
