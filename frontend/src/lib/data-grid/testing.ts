import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only its row buffer; and an
// option the edition lacks must fail the run rather than log and do nothing.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({ suppressRowVirtualisation: true });
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
}
