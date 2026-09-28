import userEvent from "@testing-library/user-event";

export async function openMenu(trigger: HTMLElement): Promise<void> {
	trigger.focus();
	await userEvent.keyboard("{Enter}");
}
