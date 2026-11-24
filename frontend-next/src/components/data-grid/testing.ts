import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";
import { onTestFinished } from "vitest";

export { agTestIdFor as gridTestId } from "ag-grid-community";

export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		suppressColumnVirtualisation: true,
	});
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return this.classList.contains("ag-cell")
			? new DOMRect(0, 0, 120, 32)
			: measure.call(this);
	};
}

export function watchScroll() {
	const scrolled: number[] = [];
	const at = new WeakMap<object, number>();
	Object.defineProperty(HTMLElement.prototype, "scrollTop", {
		configurable: true,
		get() {
			return at.get(this) ?? 0;
		},
		set(value: number) {
			at.set(this, value);
			scrolled.push(value);
		},
	});
	onTestFinished(() => {
		Reflect.deleteProperty(HTMLElement.prototype, "scrollTop");
	});
	return scrolled;
}
