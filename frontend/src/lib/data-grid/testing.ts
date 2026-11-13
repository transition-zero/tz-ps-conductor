import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";

import { onTestFinished, vi } from "vitest";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only the rows and columns in its
// buffer, and a popup inside the unstyled grid finds no offset parent to place itself
// against. jsdom resolves CSS variables, so ag-grid takes it for a browser and keeps
// column virtualisation on even though the viewport measures zero wide.
// An option the edition lacks must fail the run rather than log and do nothing.
// Every 200 ms ag-grid closes a popup editor whose cell measures zero, taking it
// for a cell that has left the page, so a cell measures one pixel here; otherwise an
// edit that outlasts the check is dropped.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		suppressColumnVirtualisation: true,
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

// jsdom measures every element as zero wide. Only the grid's own box takes this
// width, so ag-grid's layout inside it is unchanged.
export function stubGridWidth(width: number): void {
	const spy = vi
		.spyOn(HTMLElement.prototype, "clientWidth", "get")
		.mockImplementation(function (this: HTMLElement) {
			return this.hasAttribute("data-grid") ? width : 0;
		});
	onTestFinished(() => spy.mockRestore());
}
