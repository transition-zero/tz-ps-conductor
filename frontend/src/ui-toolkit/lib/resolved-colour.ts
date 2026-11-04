export function resolvedColour(variable: string) {
	const probe = document.createElement("span");
	probe.style.color = `var(${variable})`;
	document.body.append(probe);
	const colour = getComputedStyle(probe).color;
	probe.remove();
	return colour;
}
