/** Whether a field has help for its ⓘ to open: a description or a unit. */
export const hasFieldHelp = ({
	description,
	unit,
}: {
	description?: string | null;
	unit?: string | null;
}) => Boolean(description) || Boolean(unit);
