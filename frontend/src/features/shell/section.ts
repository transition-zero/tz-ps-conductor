export type Section = "projects" | "frameworks";

export const SECTIONS = [
	{ section: "projects", label: "Projects", to: "/projects" },
	{ section: "frameworks", label: "Frameworks", to: "/frameworks" },
] as const satisfies readonly { section: Section; label: string; to: string }[];

export function sectionOf(pathname: string): Section {
	return pathname === "/frameworks" || pathname.startsWith("/frameworks/")
		? "frameworks"
		: "projects";
}
