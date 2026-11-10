import {
	enableDevValidations,
	provideGlobalGridOptions,
	setupAgTestIds,
} from "ag-grid-community";

export { agTestIdFor as gridTestId } from "ag-grid-community";

// jsdom has no layout, so a virtualised grid renders only the rows and columns in its
// buffer. jsdom resolves CSS variables, so AG Grid takes it for a browser and keeps
// column virtualisation on even though the viewport measures zero wide. An option the
// edition lacks must fail the run rather than log and do nothing.
export function configureGridForTests(): void {
	setupAgTestIds();
	provideGlobalGridOptions({
		suppressRowVirtualisation: true,
		suppressColumnVirtualisation: true,
	});
	enableDevValidations({ throwOn: ["error"], showOverlayOn: [] });
}
