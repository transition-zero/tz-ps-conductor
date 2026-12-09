import { createContext, type RefObject } from "react";

/**
 * Where a popup inside it mounts, such as a field's help or a grid's filter: a modal
 * outside which the popup would draw behind it and assistive technology could not
 * reach it. A Base UI popup in a Base UI dialog needs none, but any modal that holds a
 * `DataGrid` must provide it: AG Grid's filters and editors are not Base UI portals.
 */
export const PopupContainer = createContext<
	RefObject<HTMLElement | null> | undefined
>(undefined);
