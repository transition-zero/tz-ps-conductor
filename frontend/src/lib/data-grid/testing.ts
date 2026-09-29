import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only its row buffer, and a
// popup inside the unstyled grid finds no offset parent to place itself against.
// An option the edition lacks must fail the run rather than log and do nothing.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		popupParent: document.body,
	});
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
}
