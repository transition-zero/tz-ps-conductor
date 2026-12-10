import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { BlankNetworkPanel } from "@/features/networks/blank-network-panel";
import { CopyNetworkPanel } from "@/features/networks/copy-network-panel";
import {
	ImportNetworkPanel,
	ImportNetworkPanelTrackers,
} from "@/features/networks/import-network-panel";
import { NetworkFileDropLabel } from "@/features/networks/network-file-drop";
import { useImportQueue } from "@/features/networks/use-import-queue";
import { useImportTray } from "@/features/networks/use-import-tray";
import { useNetworkFileDrop } from "@/features/networks/use-network-file-drop";
import {
	type NewNetworkTab,
	useNewNetwork,
} from "@/features/networks/use-new-network";
import { useNewNetworkFields } from "@/features/networks/use-new-network-fields";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/ui/dialog";
import { CopyIcon, FileUpIcon, PlusIcon } from "@/ui/icons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { toast } from "@/ui/toast";

export function NewNetworkDialog() {
	const { t } = useLingui();
	const isOpen = useNewNetwork((state) => state.isOpen);
	const close = useNewNetwork((state) => state.close);
	const retry = useNewNetwork((state) => state.retry);
	const [busy, setBusy] = useState(false);
	const sending = useImportQueue((state) => state.sending);
	const [running, setRunning] = useState<string>();
	const runningRef = useRef(running);
	useEffect(() => {
		runningRef.current = running;
	}, [running]);
	// Leaving the not-found page swaps its dialog for the shell's: a running import
	// goes to the tray rather than losing its watcher.
	useEffect(
		() => () => {
			if (runningRef.current) {
				useImportTray.getState().watch(undefined);
				useNewNetwork.getState().close();
			}
		},
		[],
	);

	const toBackground = (id: string) => {
		const name =
			useImportTray.getState().entries.find((entry) => entry.id === id)?.name ??
			"";
		const shown = toast.add({
			title: t`Importing ${name}`,
			actionProps: {
				children: t`Show`,
				onClick: () => {
					toast.close(shown);
					useImportTray.getState().setOpen(true);
				},
			},
		});
		setRunning(undefined);
		useImportTray.getState().watch(undefined);
		close();
	};
	const done = () => {
		// A list never sent goes as a form's file does; one a send left behind stays.
		const queue = useImportQueue.getState();
		if (queue.rows.every((row) => row.status === "waiting")) queue.clear();
		setRunning(undefined);
		useImportTray.getState().watch(undefined);
		close();
	};

	return (
		<>
			<Dialog
				open={isOpen}
				onOpenChange={(next) => {
					if (next) return;
					// The send carries on, and the tray shows it.
					if (sending) {
						done();
						return;
					}
					if (busy) return;
					if (running) toBackground(running);
					else done();
				}}
			>
				<DialogContent className="sm:max-w-140" showCloseButton={!busy}>
					{/* A retry starts the dialog over, even one sent while it shows the failure. */}
					<NewNetworkDialogBody
						key={retry?.replaces}
						busy={busy || sending}
						refusesDrop={busy || sending || running !== undefined}
						onBusyChange={setBusy}
						onRunningChange={setRunning}
						onBackground={toBackground}
						onDone={done}
					/>
				</DialogContent>
			</Dialog>
			<ImportNetworkPanelTrackers />
		</>
	);
}

function NewNetworkDialogBody({
	busy,
	refusesDrop,
	onBusyChange,
	onRunningChange,
	onBackground,
	onDone,
}: {
	busy: boolean;
	refusesDrop: boolean;
	onBusyChange: (busy: boolean) => void;
	onRunningChange: (id: string | undefined) => void;
	onBackground: (id: string) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const tab = useNewNetwork((state) => state.tab);
	const setTab = useNewNetwork((state) => state.setTab);
	const project = useNewNetwork((state) => state.project);
	const keptProject = useImportQueue((state) => state.kept?.project);
	const fields = useNewNetworkFields(project ?? keptProject);
	const [openedOn] = useState(tab);
	const [visited, setVisited] = useState<NewNetworkTab[]>([tab]);
	if (!visited.includes(tab)) setVisited([...visited, tab]);
	const [importing, setImporting] = useState(false);
	const [making, setMaking] = useState(false);
	const networkFile = useNetworkFileDrop();
	useWindowDropHandler({
		label: networkFile.guides ? (
			<NetworkFileDropLabel place={{ kind: "dialog" }} />
		) : undefined,
		accept: [".nc"],
		off: networkFile.off,
		modal: true,
		onDrop: (drop) => {
			if (refusesDrop)
				toast.add({
					title: t`A network is already being created.`,
					type: "error",
				});
			else networkFile.drop(drop);
		},
	});

	const panel = { fields, onBusyChange, onDone };
	const tabs = [
		{ value: "blank", icon: <PlusIcon />, label: t`Blank` },
		{ value: "import", icon: <FileUpIcon />, label: t`Import file` },
		{ value: "copy", icon: <CopyIcon />, label: t`Copy existing` },
	] as const;

	// Each panel mounts on its first visit and stays, so switching back keeps its file,
	// source or time axis.
	return (
		<Tabs
			value={tab}
			onValueChange={(next: NewNetworkTab) => setTab(next)}
			className="gap-5"
		>
			{!importing && !(making && tab === "copy") && (
				<div className="grid grid-cols-1 gap-4">
					<DialogHeader>
						<DialogTitle>{t`New network`}</DialogTitle>
					</DialogHeader>
					<TabsList
						aria-label={t`How to create the network`}
						className="grid w-full grid-cols-3"
					>
						{tabs.map((item) => (
							<TabsTrigger key={item.value} value={item.value} disabled={busy}>
								{item.icon}
								{item.label}
							</TabsTrigger>
						))}
					</TabsList>
				</div>
			)}
			<TabsContent value="blank" keepMounted>
				{visited.includes("blank") && (
					<BlankNetworkPanel
						{...panel}
						active={tab === "blank"}
						autoFocus={openedOn === "blank"}
					/>
				)}
			</TabsContent>
			<TabsContent value="import" keepMounted>
				{visited.includes("import") && (
					<ImportNetworkPanel
						{...panel}
						active={tab === "import"}
						autoFocus={openedOn === "import"}
						onRunningChange={onRunningChange}
						onProgressChange={setImporting}
						onBackground={onBackground}
					/>
				)}
			</TabsContent>
			<TabsContent value="copy" keepMounted>
				{visited.includes("copy") && (
					<CopyNetworkPanel
						{...panel}
						active={tab === "copy"}
						autoFocus={openedOn === "copy"}
						onMakingChange={setMaking}
					/>
				)}
			</TabsContent>
		</Tabs>
	);
}
