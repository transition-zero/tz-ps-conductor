import { detectPlatform } from "@tanstack/react-hotkeys";

export const ON_MAC = detectPlatform() === "mac";
