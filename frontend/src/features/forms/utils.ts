export const hasFieldHelp = ({
	description,
	unit,
}: {
	description?: string | null;
	unit?: string | null;
}) => Boolean(description) || Boolean(unit);
