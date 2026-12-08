// A click on one of these does its own thing, and does not open the row.
export const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem], [col-id=ag-Grid-SelectionColumn]";

/** Whether a click on a cell opens it: a plain single click outside the cell's own controls. */
export function isOpeningClick(click: MouseEvent): boolean {
	const target = click.target;
	return (
		click.detail <= 1 &&
		!click.shiftKey &&
		!click.ctrlKey &&
		!click.metaKey &&
		!(target instanceof Element && target.closest(OWN_CLICK))
	);
}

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
