import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";
import { onTestFinished } from "vitest";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only the rows and columns in its
// buffer. jsdom resolves CSS variables, so AG Grid takes it for a browser and keeps
// column virtualisation on even though the viewport measures zero wide. An option the
// edition lacks must fail the run rather than log and do nothing.
//
// Every 200ms AG Grid closes a popup whose anchor (an editor's cell, a filter's header
// button) measures 0x0, taking it to have left the page, and in jsdom every element
// measures 0x0.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		suppressColumnVirtualisation: true,
	});
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
	const measure = Element.prototype.getBoundingClientRect;
	// Held now: an AG Grid timer can call this after the environment has removed its
	// globals.
	const Rect = DOMRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return this.matches(".ag-cell, .ag-header-cell-filter-button")
			? new Rect(0, 0, 120, 32)
			: measure.call(this);
	};
	// AG Grid takes a scrollbar probe 0 wide for a grid not laid out yet and measures
	// again on every read of the width, and adding and removing the probe empties
	// jsdom's style cache for the whole document. 15px is a classic scrollbar.
	Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.classList.contains("ag-scrollbar-probe")
				? this.clientWidth + 15
				: 0;
		},
	});
}

/**
 * Records every scrollTop written inside a grid. Other scroll areas are left out: an
 * inspector opening beside the grid puts its own form back at the top.
 */
export function watchScroll() {
	const scrolled: number[] = [];
	const at = new WeakMap<object, number>();
	Object.defineProperty(HTMLElement.prototype, "scrollTop", {
		configurable: true,
		get() {
			return at.get(this) ?? 0;
		},
		set(this: HTMLElement, value: number) {
			at.set(this, value);
			if (this.closest(".ag-root-wrapper")) scrolled.push(value);
		},
	});
	onTestFinished(() => {
		Reflect.deleteProperty(HTMLElement.prototype, "scrollTop");
	});
	return scrolled;
}
