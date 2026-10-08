import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only its row buffer, and a
// popup inside the unstyled grid finds no offset parent to place itself against.
// An option the edition lacks must fail the run rather than log and do nothing.
// Every 200 ms ag-grid closes a popup editor whose cell measures zero, taking it
// for a cell that has left the page, so a cell measures one pixel here; otherwise an
// edit that outlasts the check is dropped.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		popupParent: document.body,
	});
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function () {
		return this.classList.contains("ag-cell")
			? new DOMRect(0, 0, 1, 1)
			: measure.call(this);
	};
}
