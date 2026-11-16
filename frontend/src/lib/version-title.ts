export function versionTitle(verb: string, kind: string, name: string): string {
	return `${verb} ${kind} ${name}`.replace(/\s+/g, " ").trim();
}
