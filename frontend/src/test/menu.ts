import userEvent from "@testing-library/user-event";

// jsdom lays nothing out, so every pointer lands on the shell's resize handle,
// which takes the pointerdown a menu opens on. Open menus from the keyboard.
export async function openMenu(trigger: HTMLElement): Promise<void> {
	trigger.focus();
	await userEvent.keyboard("{Enter}");
}
