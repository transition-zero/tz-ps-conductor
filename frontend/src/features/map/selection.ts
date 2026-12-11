import { useInspector } from "@/features/inspector/use-inspector";
import { MAP_TYPE_GLYPH, type MapType } from "@/features/map/constants";
import { useMapTable } from "@/features/map/use-map-table";

export type Selection = { type: MapType; name: string };

const isMapType = (type: string): type is MapType =>
	Object.hasOwn(MAP_TYPE_GLYPH, type);

export function validateMapSearch(search: Record<string, unknown>): {
	selected?: string;
} {
	return typeof search.selected === "string"
		? { selected: search.selected }
		: {};
}

/**
 * Reads `?selected=`, a url token and a component name, or `null` when it names no
 * map type or no component.
 * @example
 * parseSelected("lines/n-c"); // { type: "lines", name: "n-c" }
 * parseSelected("buses/a/b"); // { type: "buses", name: "a/b" }
 */
export function parseSelected(selected: unknown): Selection | null {
	if (typeof selected !== "string") return null;
	const at = selected.indexOf("/");
	if (at < 1) return null;
	const type = selected.slice(0, at);
	const name = selected.slice(at + 1);
	return isMapType(type) && name !== "" ? { type, name } : null;
}

export function followSelection(
	{
		project,
		name,
		version,
	}: { project: string; name: string; version?: string },
	selected: string | undefined,
) {
	const { target, open, close } = useInspector.getState();
	const picked = parseSelected(selected);
	if (target === null) return;
	if (
		picked !== null &&
		target.project === project &&
		target.name === name &&
		target.pinned === version
	) {
		if (picked.type !== target.type || picked.name !== target.component)
			open({ ...target, type: picked.type, component: picked.name });
		return;
	}
	const inside = target.container.contains(document.activeElement);
	close();
	if (inside) target.returnFocus.focus();
}

/** The network and version a table shows, so a reveal lands only on that version's grid. */
export const tableAt = ({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
}) => `${project}/${name}/${version ?? ""}`;

export function enterSelection(selected: string | undefined, at: string) {
	const next = parseSelected(selected);
	useMapTable.setState({
		type: next?.type ?? "buses",
		reveal: next && { ...next, at },
		filters: null,
	});
}

/**
 * Selects and scrolls to the row when the live grid shows `at` on the selection's tab;
 * otherwise switches the tab and leaves a pending reveal for the grid that shows it.
 */
export function revealSelection(selected: string | undefined, at: string) {
	const next = parseSelected(selected);
	const { type, grid, shows } = useMapTable.getState();
	const live = shows === at ? grid : null;
	const here = next !== null && type === next.type;
	live?.selectRow(here ? next.name : null);
	if (next === null || (here && live?.scrollToRow(next.name)))
		useMapTable.setState({ reveal: null });
	else
		useMapTable.setState({
			type: next.type,
			reveal: { ...next, at },
			...(next.type !== type && { filters: null }),
		});
}

export const inspectorRoute = {
	validateSearch: validateMapSearch,
	onEnter: ({
		params,
		search,
	}: {
		params: { project: string; name: string; version?: string };
		search: { selected?: string };
	}) => enterSelection(search.selected, tableAt(params)),
	onStay: ({
		params,
		search,
	}: {
		params: { project: string; name: string; version?: string };
		search: { selected?: string };
	}) => {
		followSelection(params, search.selected);
		revealSelection(search.selected, tableAt(params));
	},
	onLeave: () => useInspector.getState().close(),
};
