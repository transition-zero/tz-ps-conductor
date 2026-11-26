// A click on one of these does its own thing, and does not open the row.
export const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem], [col-id=ag-Grid-SelectionColumn]";

/** The control Enter on a cell reaches: the first in it not taken out of the tab order or disabled. */
export function cellControl(cell: Element): HTMLElement | undefined {
	const control = [...cell.querySelectorAll(OWN_CLICK)].find(
		// A label takes no focus, the control inside it does; a disabled control takes no
		// press.
		(each) =>
			each.getAttribute("tabindex") !== "-1" &&
			!(each instanceof HTMLLabelElement) &&
			!each.matches(":disabled"),
	);
	return control instanceof HTMLElement ? control : undefined;
}
