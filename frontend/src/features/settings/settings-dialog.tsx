import { GearSixIcon } from "@phosphor-icons/react";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import {
	turnBetaModeOff,
	turnBetaModeOn,
	useIsBetaModeOn,
} from "#/features/beta/beta-mode";
import { FieldMessage } from "#/features/forms/field-message";
import { Checkbox } from "#/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/ui/components/dialog";
import { Field, FieldContent, FieldLabel } from "#/ui/components/field";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "#/ui/components/sidebar";
import { useKonamiCode } from "./konami-code";

export function SettingsItem() {
	const [openings, setOpenings] = useState(0);

	return (
		<Dialog
			onOpenChange={(isOpen) => {
				if (isOpen) {
					setOpenings((count) => count + 1);
				}
			}}
		>
			<SidebarMenu className="px-1 pb-1">
				<SidebarMenuItem>
					<DialogTrigger render={<SidebarMenuButton />}>
						<GearSixIcon />
						<span>Settings</span>
					</DialogTrigger>
				</SidebarMenuItem>
			</SidebarMenu>
			{/* A new key each time the dialog opens, so the Konami code starts again and its setting hides. */}
			<SettingsContent key={openings} />
		</Dialog>
	);
}

function SettingsContent() {
	const isBetaModeOn = useIsBetaModeOn();
	// The setting shows if beta mode is on when the dialog opens, and stays until the dialog closes.
	const [isRevealed, setRevealed] = useState(isBetaModeOn);
	const onKeyDown = useKonamiCode(() => setRevealed(true));

	return (
		<DialogContent onKeyDown={onKeyDown}>
			<DialogHeader>
				<DialogTitle>Settings</DialogTitle>
			</DialogHeader>
			{isRevealed ? (
				<BetaSetting isOn={isBetaModeOn} />
			) : (
				<p className="text-muted-foreground">No settings yet.</p>
			)}
		</DialogContent>
	);
}

const BETA_SETTING_ID = "settings-beta-mode";

function BetaSetting({ isOn }: { isOn: boolean }) {
	const router = useRouter();

	return (
		<Field orientation="horizontal">
			<Checkbox
				id={BETA_SETTING_ID}
				checked={isOn}
				onCheckedChange={(checked) => {
					if (checked) {
						turnBetaModeOn();
					} else {
						turnBetaModeOff();
					}
					// A loader reads beta mode only when it runs.
					void router.invalidate();
				}}
			/>
			<FieldContent>
				<FieldLabel htmlFor={BETA_SETTING_ID}>Beta features</FieldLabel>
				<FieldMessage description="Shows features that are not finished." />
			</FieldContent>
		</Field>
	);
}
