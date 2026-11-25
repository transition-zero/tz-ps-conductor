import { createContext, type RefObject } from "react";

/**
 * Where a popup inside it mounts, such as a field's help or a grid's filter: a modal
 * that is not a Base UI dialog, outside which the popup would draw behind it and
 * assistive technology could not reach it.
 */
export const PopupContainer = createContext<
	RefObject<HTMLElement | null> | undefined
>(undefined);
