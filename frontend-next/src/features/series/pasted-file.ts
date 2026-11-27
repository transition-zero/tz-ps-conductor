export const PASTED_FILE_NAME = "clipboard.csv";

export const pastedFile = (text: string) =>
	new File([text], PASTED_FILE_NAME, { type: "text/csv" });
