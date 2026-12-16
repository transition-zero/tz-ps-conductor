import { Trans, useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	skipToken,
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	Fragment,
	type ReactNode,
	type RefObject,
	useRef,
	useState,
} from "react";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import conductorIcon from "@/features/shell/conductor-icon.svg";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/ui/dialog";
import {
	BotIcon,
	CheckIcon,
	CopyIcon,
	FolderIcon,
	HistoryIcon,
	Loader2Icon,
	MapIcon,
	PlayIcon,
	PlusIcon,
	RotateCwIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";
import { WELCOME_SEEN_KEY } from "./constants";
import type {
	DesktopWelcome,
	GurobiInstall,
	GurobiProgress,
	WelcomeApply,
	WelcomeChoices,
} from "./desktop-bridge";
import { useHighsName } from "./use-highs-name";

const SOLVER = 1;
const DATA = 2;
const AI_CLIENTS = 3;
const UPDATES = 4;
const CLOSING = new Set(["applied", "stopped", "waiting"]);
const STEP_EVENTS = [undefined, "solver", "data_folder", "ai_agents"] as const;
const GUROBI_OUTCOMES = {
	installed: "added",
	cancelled: "cancelled",
	refused: "failed",
} as const;
// Turning usage data off reloads the page at once, so the SDK gets this long to send
// what the welcome has tracked.
const SEND_MS = 1_000;
const WELCOME = ["desktop", "welcome"] as const;
const WELCOME_VIEW = [...WELCOME, "view"] as const;
const WELCOME_APPLY = [...WELCOME, "apply"] as const;
// The bridge is local IPC, which TanStack Query would otherwise pause while offline.
const LOCAL = "always";
const noop = () => {};
const NEWSLETTER_URL =
	"https://api.hsforms.com/submissions/v3/integration/submit";
const SUBSCRIBE_MS = 10_000;
const PRIVACY_URL = "https://www.transitionzero.org/privacy-policy";

type NewsletterForm = NonNullable<WelcomeChoices["newsletter"]>;
type SubscribeFailure = UsageEvents["newsletter_subscribe_failed"];

type Stage = (action: () => Promise<unknown>) => void;

function completion(
	view: WelcomeChoices,
	skipped: "yes" | "no",
): UsageEvents["welcome_completed"] {
	return {
		solver: view.gurobi === "ready" ? "gurobi" : "highs",
		ai_agents: view.aiClients ? "on" : "off",
		data_folder: view.folder === view.defaultFolder ? "default" : "custom",
		skipped,
	};
}

/** Usage data last, as nothing after it is sent. */
function trackFinish(view: WelcomeChoices) {
	track("welcome_completed", completion(view, "no"));
	if (view.aiClients !== view.aiClientsSaved) {
		track("ai_agents_toggled", {
			on: view.aiClients ? "yes" : "no",
			where: "welcome",
		});
	}
	if (view.usageData === false) {
		track("usage_data_turned_off", { where: "welcome" });
	}
}

/** No `pageUri`, which HubSpot refuses unless it is a URL, and no `hutk`, as the app
 * has no HubSpot cookie. */
async function subscribe(
	{ portalId, formId }: NewsletterForm,
	email: string,
): Promise<SubscribeFailure | undefined> {
	try {
		// biome-ignore lint/style/noRestrictedGlobals: HubSpot is not our API, so the SDK cannot call it
		const response = await fetch(`${NEWSLETTER_URL}/${portalId}/${formId}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				fields: [{ name: "email", value: email }],
				submittedAt: Date.now(),
				context: { pageName: "Conductor" },
			}),
			signal: AbortSignal.timeout(SUBSCRIBE_MS),
		});
		if (response.ok) {
			return undefined;
		}
		const body: unknown =
			response.status === 400
				? await response.json().catch((error: unknown) => {
						if (error instanceof SyntaxError) {
							return null;
						}
						throw error;
					})
				: null;
		const errors = (body as { errors?: unknown } | null)?.errors;
		return Array.isArray(errors) &&
			errors.some((error) => error?.errorType === "INVALID_EMAIL")
			? { reason: "invalid_email" }
			: { reason: "http_error", status: response.status };
	} catch (error) {
		return {
			reason:
				error instanceof DOMException && error.name === "TimeoutError"
					? "timeout"
					: "network",
		};
	}
}

function isSeen(): boolean {
	try {
		return localStorage.getItem(WELCOME_SEEN_KEY) !== null;
	} catch {
		return true;
	}
}

/** Shown once: in the desktop app until its `welcomeShown` preference is set, and in a
 * browser until this browser's storage says it was seen. */
export function WelcomeDialog() {
	const bridge = window.desktop?.welcome;
	const { t } = useLingui();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const finished = useRef(false);
	const [closed, setClosed] = useState(() => bridge === undefined && isSeen());
	const { data: view } = useQuery({
		queryKey: WELCOME_VIEW,
		queryFn: bridge === undefined ? skipToken : () => bridge.view(),
		networkMode: LOCAL,
	});
	const applying = useIsMutating({ mutationKey: WELCOME_APPLY }) > 0;
	const open = !closed && (bridge === undefined || view?.shown === false);

	const hide = () => {
		setClosed(true);
		queryClient.setQueryData(WELCOME_VIEW, { shown: true });
	};

	const close = () => {
		hide();
		if (bridge !== undefined) {
			void bridge.dismiss().catch(() => {});
			return;
		}
		try {
			localStorage.setItem(WELCOME_SEEN_KEY, "true");
		} catch {}
	};

	const skip = () => {
		if (view !== undefined && !view.shown && !finished.current) {
			track("welcome_completed", completion(view, "yes"));
		}
		close();
	};

	const goHome = () => {
		close();
		void navigate({ to: "/" });
	};

	return (
		<Dialog open={open} onOpenChange={(next) => !next && !applying && skip()}>
			<DialogContent className="gap-6 p-8 sm:max-w-2xl">
				{bridge === undefined || view === undefined || view.shown ? (
					<WelcomeStep desktop={false}>
						<Button size="lg" onClick={goHome}>
							{t`Go to Home`}
						</Button>
					</WelcomeStep>
				) : (
					<DesktopSteps
						welcome={bridge}
						view={view}
						finished={finished}
						onSkip={skip}
						onApplied={() => {
							hide();
							void navigate({ to: "/" });
						}}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function DesktopSteps({
	welcome,
	view,
	finished,
	onSkip,
	onApplied,
}: {
	welcome: DesktopWelcome;
	view: WelcomeChoices;
	finished: RefObject<boolean>;
	onSkip: () => void;
	onApplied: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [step, setStep] = useState(0);
	const [subscribed, setSubscribed] = useState<string>();
	const updates = view.newsletter !== undefined;
	const start = updates ? UPDATES + 1 : UPDATES;
	const busy = useIsMutating({ mutationKey: WELCOME }) > 0;
	const stage = useMutation({
		mutationKey: WELCOME,
		mutationFn: (action: () => Promise<unknown>) => action().catch(() => {}),
		networkMode: LOCAL,
		// Returned, so it stays pending until the re-read view lands.
		onSettled: () => queryClient.invalidateQueries({ queryKey: WELCOME_VIEW }),
	});
	const apply = useMutation({
		mutationKey: WELCOME_APPLY,
		mutationFn: async () => {
			// Sent before apply: a restart replaces the page, and turning usage data off
			// stops Userpilot, before apply returns.
			if (!finished.current) {
				finished.current = true;
				trackFinish(view);
				if (view.usageData === false) {
					await new Promise((resolve) => setTimeout(resolve, SEND_MS));
				}
			}
			return welcome.apply().catch((): WelcomeApply => ({ outcome: "failed" }));
		},
		networkMode: LOCAL,
		onSuccess: (result) => {
			if (CLOSING.has(result.outcome)) {
				onApplied();
			}
		},
		onSettled: () => queryClient.invalidateQueries({ queryKey: WELCOME_VIEW }),
	});
	const onChange: Stage = (action) => stage.mutate(action);
	const leave = (via: "continue" | "back") => {
		const left = STEP_EVENTS[step];
		if (left !== undefined) {
			track("welcome_step_completed", { step: left, via });
		}
		setStep(via === "continue" ? step + 1 : step - 1);
	};
	const result = apply.data;
	const refusal =
		result === undefined ||
		result.outcome === "cancelled" ||
		CLOSING.has(result.outcome)
			? undefined
			: (result.message ??
				Object.values(result.errors ?? {})[0] ??
				(result.outcome === "read-only"
					? t`The config file cannot be changed from Conductor, so these settings were not applied. Change them in the file.`
					: result.outcome === "installing"
						? t`Gurobi is still downloading in Settings. Wait for it, then try again.`
						: t`Conductor could not apply these settings.`));

	if (step === 0) {
		return (
			<WelcomeStep desktop updates={updates}>
				<Button variant="ghost" size="lg" onClick={onSkip}>
					{t`Skip setup`}
				</Button>
				<Button size="lg" onClick={() => setStep(SOLVER)}>
					{t`Get started`}
				</Button>
			</WelcomeStep>
		);
	}
	return (
		<>
			<StepsHeader step={step} updates={updates} />
			{step === SOLVER && <SolverStep welcome={welcome} view={view} />}
			{step === DATA && (
				<DataStep view={view} welcome={welcome} onChange={onChange} />
			)}
			{step === AI_CLIENTS && (
				<AiClientsStep view={view} welcome={welcome} onChange={onChange} />
			)}
			{step === UPDATES && view.newsletter !== undefined && (
				<NewsletterStep
					form={view.newsletter}
					tracked={view.usageData !== false}
					subscribed={subscribed}
					onSubscribed={setSubscribed}
				/>
			)}
			{step === start && (
				<StartStep
					view={view}
					refusal={refusal}
					disabled={busy}
					onEdit={setStep}
				/>
			)}
			<StepFooter
				hint={
					step === start
						? t`Change any of these later in Settings.`
						: [
								"",
								t`Settings › Solving`,
								view.usageData === undefined
									? t`Settings › Storage`
									: t`Settings › Storage and Diagnostics`,
								t`Settings › AI Agents`,
								"",
							][step]
				}
			>
				<Button
					variant="ghost"
					size="lg"
					disabled={busy}
					onClick={() => leave("back")}
				>
					{t`Back`}
				</Button>
				{step === UPDATES && updates && subscribed === undefined ? (
					<Button
						variant="outline"
						size="lg"
						disabled={busy}
						onClick={() => leave("continue")}
					>
						{t`Skip`}
					</Button>
				) : step < start ? (
					<Button size="lg" disabled={busy} onClick={() => leave("continue")}>
						{t`Continue`}
					</Button>
				) : (
					<Button size="lg" disabled={busy} onClick={() => apply.mutate()}>
						{view.changes.length === 0
							? t`Go to Home`
							: t`Restart and go to Home`}
					</Button>
				)}
			</StepFooter>
		</>
	);
}

function StepsHeader({
	step,
	updates,
}: {
	step: number | undefined;
	updates: boolean;
}) {
	return (
		<div className="flex items-center gap-8">
			<img src={conductorIcon} alt="" className="size-12 rounded-xl" />
			{step !== undefined && <Steps step={step} updates={updates} />}
		</div>
	);
}

function Steps({ step, updates }: { step: number; updates: boolean }) {
	const { t } = useLingui();
	const names = [
		t`Welcome`,
		t`Solver`,
		t`Data`,
		t`AI agents`,
		...(updates ? [t`Updates`] : []),
		t`Start`,
	];
	return (
		<ol className="flex items-center gap-2 text-sm text-muted-foreground">
			{names.map((name, index) => (
				<Fragment key={name}>
					{index > 0 && (
						<li aria-hidden className="h-px w-3 bg-border-strong" />
					)}
					<li
						aria-current={index === step ? "step" : undefined}
						className={cn(
							"flex items-center gap-1.5",
							index === step && "font-medium text-foreground",
						)}
					>
						<span
							className={cn(
								"grid size-5 place-items-center rounded-full border text-2xs",
								index === step &&
									"border-primary bg-primary text-primary-foreground",
								index < step && "border-info/50 text-info",
							)}
						>
							{index < step ? <CheckIcon className="size-3" /> : index + 1}
						</span>
						{name}
					</li>
				</Fragment>
			))}
		</ol>
	);
}

function StepHeading({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-2">
			<DialogTitle className="text-xl font-semibold">{title}</DialogTitle>
			{children && (
				<DialogDescription className="text-base">{children}</DialogDescription>
			)}
		</div>
	);
}

function StepFooter({
	hint,
	children,
}: {
	hint: string | undefined;
	children: ReactNode;
}) {
	return (
		<DialogFooter className="-mx-8 -mb-8 items-center bg-muted/50 px-8 py-4">
			<p className="me-auto text-sm text-muted-foreground">{hint}</p>
			{children}
		</DialogFooter>
	);
}

function Note({ children }: { children: ReactNode }) {
	return (
		<p className="flex gap-2 rounded-lg border border-info/40 bg-info/10 px-4 py-3 text-sm">
			<RotateCwIcon className="mt-0.5 size-4 shrink-0 text-info" />
			{children}
		</p>
	);
}

function WelcomeStep({
	desktop,
	updates = false,
	children,
}: {
	desktop: boolean;
	updates?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const highs = useHighsName();
	const features = [
		{
			icon: <MapIcon />,
			title: t`Model on a map or in a table`,
			text: t`Build PyPSA networks and edit them where it suits you.`,
		},
		{
			icon: <HistoryIcon />,
			title: t`Every version kept`,
			text: t`See what changed between versions and go back to any earlier one.`,
		},
		desktop
			? {
					icon: <PlayIcon />,
					title: t`Solve here, no cloud account`,
					text: t`${highs} comes with Conductor. Use Gurobi if you have a licence.`,
				}
			: {
					icon: <PlayIcon />,
					title: t`Solve with ${highs} or Gurobi`,
					text: t`Whichever solvers your Conductor server offers.`,
				},
		{
			icon: <BotIcon />,
			title: t`Work with an AI agent`,
			text: t`Let an AI agent read networks, solve them and read results over MCP.`,
		},
	];
	return (
		<>
			<StepsHeader step={desktop ? 0 : undefined} updates={updates} />
			<StepHeading title={t`Welcome to Conductor`}>
				{desktop
					? t`Build energy-system models, solve them on this computer and compare the results. A few quick choices, and you can change any of them later.`
					: t`Build energy-system models, solve them and compare the results.`}
			</StepHeading>
			<ul className="divide-y border-t">
				{features.map(({ icon, title, text }) => (
					<li key={title} className="flex gap-4 py-4 last:pb-0">
						<span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted [&_svg]:size-4.5">
							{icon}
						</span>
						<span className="flex flex-col gap-0.5">
							<span className="font-medium">{title}</span>
							<span className="text-muted-foreground">{text}</span>
						</span>
					</li>
				))}
			</ul>
			<StepFooter
				hint={desktop ? t`Change any of this later in Settings.` : undefined}
			>
				{children}
			</StepFooter>
		</>
	);
}

function SolverRow({
	icon,
	name,
	badge,
	text,
	status,
	children,
}: {
	icon: ReactNode;
	name: string;
	badge: string;
	text: string;
	status: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div className="flex gap-3 rounded-lg border p-4">
			{icon}
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<p className="flex items-center gap-2">
					<span className="font-semibold">{name}</span>
					<Badge variant="outline">{badge}</Badge>
				</p>
				<p className="text-muted-foreground">{text}</p>
				{children}
			</div>
			<div className="shrink-0">{status}</div>
		</div>
	);
}

function SolverStep({
	welcome,
	view,
}: {
	welcome: DesktopWelcome;
	view: WelcomeChoices;
}) {
	const { t, i18n } = useLingui();
	const highs = useHighsName();
	const queryClient = useQueryClient();
	const [progress, setProgress] = useState<{
		shown: GurobiProgress;
		licenceFile?: string;
	}>();
	const add = useMutation({
		mutationKey: WELCOME,
		networkMode: LOCAL,
		mutationFn: async () => {
			const stop = welcome.onGurobiProgress((shown, licenceFile) =>
				setProgress({ shown, licenceFile }),
			);
			try {
				return await welcome.addGurobi().catch(
					(): GurobiInstall => ({
						outcome: "refused",
						message: t`Conductor could not add Gurobi.`,
					}),
				);
			} finally {
				stop();
				setProgress(undefined);
			}
		},
		onSuccess: (result) =>
			track("gurobi_licence_added", {
				outcome: GUROBI_OUTCOMES[result.outcome],
				where: "welcome",
			}),
		onSettled: () => queryClient.invalidateQueries({ queryKey: WELCOME_VIEW }),
	});
	const refusal =
		add.data?.outcome === "refused" ? add.data.message : undefined;

	const megabytes = (bytes: number) =>
		i18n.number(bytes / 1e6, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		});
	const ready = (
		<span className="text-sm font-medium text-success">{t`Ready`}</span>
	);

	return (
		<>
			<StepHeading title={t`Solvers`}>
				{t`Conductor comes with a solver, so you can solve straight away. If you have a Gurobi licence, add it here and you can pick Gurobi for any solve.`}
			</StepHeading>
			<div className="flex flex-col gap-3">
				<SolverRow
					icon={
						<span className="grid size-9 shrink-0 place-items-center rounded-md bg-success/12 text-success">
							<CheckIcon className="size-4.5" />
						</span>
					}
					name={highs}
					badge={t`Included`}
					text={t`Ready now, and fast enough for most models.`}
					status={ready}
				/>
				<SolverRow
					icon={
						<span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted">
							{view.gurobi === "ready" ? (
								<CheckIcon className="size-4.5 text-success" />
							) : (
								<PlusIcon className="size-4.5" />
							)}
						</span>
					}
					name="Gurobi"
					badge={t`Optional`}
					text={t`Faster on large models. Needs your own Gurobi licence.`}
					status={
						view.gurobi === "ready" ? (
							ready
						) : view.gurobi === "unavailable" ? (
							<span className="text-sm text-muted-foreground">
								{t`Not available on this computer`}
							</span>
						) : add.isPending ? (
							<Button
								variant="outline"
								onClick={() => void welcome.cancelGurobi().catch(() => {})}
							>
								{t`Cancel`}
							</Button>
						) : (
							<Button variant="outline" onClick={() => add.mutate()}>
								{t`Add licence…`}
							</Button>
						)
					}
				>
					{progress === undefined ? (
						view.gurobi === "available" && (
							<p className="mt-2 text-sm text-muted-foreground">
								<Trans>
									{/* biome-ignore lint/style/noJsxLiterals: the message holds markup */}
									Conductor also finds <code>gurobi.lic</code>
									{" on its own in your home folder or in "}
									{/* biome-ignore lint/style/noJsxLiterals: the message holds markup */}
									<code>GRB_LICENSE_FILE</code>
									{/* biome-ignore lint/style/noJsxLiterals: the message holds markup */}
									.
								</Trans>
							</p>
						)
					) : (
						<div className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">
							{progress.licenceFile !== undefined && (
								<p>
									{t`Licence`} <code>{progress.licenceFile}</code>
								</p>
							)}
							<div className="h-1.5 overflow-hidden rounded-full bg-muted">
								<div
									className="h-full bg-info"
									style={{
										width: `${(100 * progress.shown.receivedBytes) / progress.shown.totalBytes}%`,
									}}
								/>
							</div>
							<p>
								{t`Downloading… ${megabytes(progress.shown.receivedBytes)} of ${megabytes(progress.shown.totalBytes)} MB`}
							</p>
						</div>
					)}
					{refusal !== undefined && (
						<p role="alert" className="mt-2 text-sm text-destructive">
							{refusal}
						</p>
					)}
				</SolverRow>
			</div>
		</>
	);
}

function DataStep({
	welcome,
	view,
	onChange,
}: {
	welcome: DesktopWelcome;
	view: WelcomeChoices;
	onChange: Stage;
}) {
	const { t } = useLingui();
	const busy = useIsMutating({ mutationKey: WELCOME }) > 0;
	const { data: capabilities } = useQuery(getGetCapabilitiesQueryOptions());
	const kinds = [
		[t`Projects`, t`and their networks`],
		[t`Imports`, t`start from a blank network or import your own`],
		[t`Versions`, t`every save you make`],
		[t`Runs`, t`solver logs and results`],
	];
	return (
		<>
			<StepHeading title={t`Where Conductor keeps your work`}>
				{t`Everything stays on this computer, in one folder you can back up or move later.`}
			</StepHeading>
			<ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				{kinds.map(([name, text]) => (
					<li key={name} className="rounded-lg border bg-muted/50 px-4 py-3">
						<p className="font-semibold">{name}</p>
						<p className="text-sm text-muted-foreground">{text}</p>
					</li>
				))}
			</ul>
			<div className="flex flex-col gap-2">
				<p className="font-medium">{t`Data folder`}</p>
				<div className="flex gap-3">
					<p className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-md border px-3">
						<FolderIcon className="size-4 shrink-0 text-muted-foreground" />
						<code className="truncate">{view.folder}</code>
					</p>
					<Button
						variant="outline"
						size="lg"
						disabled={busy || view.folderFixedBy !== undefined}
						onClick={() => onChange(() => welcome.chooseFolder())}
					>
						{t`Change…`}
					</Button>
				</div>
				{view.folderFixedBy !== undefined ? (
					<p className="text-sm text-muted-foreground">
						{t`The environment variable ${view.folderFixedBy} sets this folder, so you cannot change it here.`}
					</p>
				) : view.folder !== view.defaultFolder ? (
					<p className="text-sm text-muted-foreground">
						{t`Default:`} <code>{view.defaultFolder}</code> ·{" "}
						<Button
							variant="link"
							className="h-auto p-0 text-info underline"
							disabled={busy}
							onClick={() => onChange(() => welcome.chooseFolder(true))}
						>
							{t`Use the default`}
						</Button>
					</p>
				) : (
					<p className="text-sm text-muted-foreground">
						{t`The default. Change it to keep your work somewhere else, such as a synced or backed-up folder.`}
					</p>
				)}
			</div>
			{view.folderChanged && (
				<Note>
					{t`Conductor restarts its server to use a new folder. It does this once, when you finish setup, and takes a few seconds. You don't need to quit the app.`}
				</Note>
			)}
			{capabilities?.network_history.reason === "git-not-installed" && (
				<p className="text-sm text-muted-foreground">
					{t`Git is not installed, so Conductor can't keep version history.`}
				</p>
			)}
			{view.usageData !== undefined && (
				<div className="flex gap-4">
					<Switch
						id="welcome-usage-data"
						aria-describedby="welcome-usage-data-hint"
						checked={view.usageData}
						disabled={busy}
						onCheckedChange={(on) =>
							onChange(() => welcome.set({ usageData: on }))
						}
						className="mt-1"
					/>
					<div className="flex flex-col gap-0.5">
						<label
							htmlFor="welcome-usage-data"
							className="font-medium text-pretty"
						>
							{t`Share usage data with TransitionZero and our analytics provider`}
						</label>
						<p id="welcome-usage-data-hint" className="text-muted-foreground">
							{t`Help us improve Conductor, and see the occasional tip or survey.`}
						</p>
					</div>
				</div>
			)}
		</>
	);
}

function AiClientsStep({
	welcome,
	view,
	onChange,
}: {
	welcome: DesktopWelcome;
	view: WelcomeChoices;
	onChange: Stage;
}) {
	const { t } = useLingui();
	const busy = useIsMutating({ mutationKey: WELCOME }) > 0;
	const url = view.mcpUrl;
	return (
		<>
			<StepHeading title={t`Work with an AI agent`}>
				{t`An AI agent on this computer can list your networks, change them, solve them and read the results, through MCP. It's off unless you turn it on.`}
			</StepHeading>
			<div className="flex gap-4 rounded-lg border p-4">
				<Switch
					id="welcome-ai-clients"
					checked={view.aiClients}
					disabled={busy}
					onCheckedChange={(on) =>
						onChange(() => welcome.set({ aiClients: on }))
					}
					className="mt-1"
				/>
				<div className="flex flex-col gap-0.5">
					<label htmlFor="welcome-ai-clients" className="font-medium">
						{t`Let AI agents connect`}
					</label>
					<p className="text-sm text-muted-foreground">
						{t`Only apps on this computer can connect. Install your AI agent before you turn this on.`}
					</p>
				</div>
			</div>
			{!view.aiClients ? (
				<p className="text-sm text-muted-foreground">
					{t`Turn it on to see the address and a prompt that sets up your agent.`}
				</p>
			) : (
				<>
					{!view.aiClientsSaved && (
						<Note>
							{t`Agents can connect once Conductor restarts its server, when you finish setup.`}
						</Note>
					)}
					{url !== undefined && <McpConnect url={url} />}
				</>
			)}
		</>
	);
}

function McpConnect({ url }: { url: string }) {
	const { t } = useLingui();
	const prompt = t`Add an MCP server named \`conductor\` that uses the Streamable HTTP transport at ${url}, then list my Conductor projects.`;
	const copy = (text: string, what: "address" | "prompt") =>
		void navigator.clipboard
			.writeText(text)
			.then(() => track("mcp_setup_copied", { what, where: "welcome" }), noop);
	return (
		<>
			<div className="flex flex-col gap-2">
				<p className="font-medium">{t`Address`}</p>
				<div className="flex gap-3">
					<code className="flex h-10 min-w-0 flex-1 items-center truncate rounded-md border bg-muted/50 px-3">
						{url}
					</code>
					<Button
						variant="outline"
						size="lg"
						onClick={() => copy(url, "address")}
					>
						<CopyIcon />
						{t`Copy`}
					</Button>
				</div>
			</div>
			<div className="flex flex-col gap-2">
				<p className="text-sm text-muted-foreground">{t`Prompt your agent:`}</p>
				<div className="relative rounded-lg border bg-muted/50 p-4 pe-12">
					<pre className="font-mono text-sm wrap-anywhere whitespace-pre-wrap">
						{prompt}
					</pre>
					<Button
						variant="ghost"
						size="icon-sm"
						className="absolute top-3 end-3"
						aria-label={t`Copy prompt`}
						onClick={() => copy(prompt, "prompt")}
					>
						<CopyIcon />
					</Button>
				</div>
			</div>
		</>
	);
}

/** `tracked` is the usage data switch as staged, since Userpilot runs until Finish. */
function NewsletterStep({
	form,
	tracked,
	subscribed,
	onSubscribed,
}: {
	form: NewsletterForm;
	tracked: boolean;
	subscribed: string | undefined;
	onSubscribed: (email: string) => void;
}) {
	const { t } = useLingui();
	const send = useMutation({
		// Under WELCOME, so Back and Skip wait for it and a second send cannot start.
		mutationKey: [...WELCOME, "newsletter"],
		mutationFn: (address: string) => subscribe(form, address),
		// Offline must fail at once rather than wait for a connection.
		networkMode: "always",
		onSuccess: (failure, address) => {
			if (failure === undefined) {
				onSubscribed(address);
			}
			if (!tracked) {
				return;
			}
			if (failure === undefined) {
				track("newsletter_subscribed");
			} else {
				track("newsletter_subscribe_failed", failure);
			}
		},
	});
	const email = useForm({
		defaultValues: { email: "" },
		onSubmit: ({ value }) => send.mutateAsync(value.email.trim()),
	});
	const empty = useStore(
		email.store,
		(state) => state.values.email.trim() === "",
	);
	const error =
		send.data === undefined || send.isPending
			? undefined
			: send.data.reason === "invalid_email"
				? t`Enter an email address, like name@example.com`
				: t`Couldn't subscribe. Check your connection and try again.`;
	return (
		<>
			<StepHeading title={t`Stay in touch`}>
				{t`Hear about new releases, features and energy modelling work from TransitionZero. This step is optional.`}
			</StepHeading>
			{subscribed === undefined ? (
				<form
					noValidate
					className="flex flex-col gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						// The form's state updates at once; the mutation's only on a later tick.
						if (!email.state.isSubmitting) {
							void email.handleSubmit();
						}
					}}
				>
					<label htmlFor="welcome-newsletter-email" className="font-medium">
						{t`Email address`}
					</label>
					<div className="flex gap-3">
						<email.Field name="email">
							{(field) => (
								<Input
									id="welcome-newsletter-email"
									type="email"
									autoComplete="email"
									placeholder={t`Enter your email`}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
									aria-invalid={error !== undefined}
									aria-describedby={
										error === undefined ? undefined : "welcome-newsletter-error"
									}
									className="h-10"
								/>
							)}
						</email.Field>
						<Button type="submit" size="lg" disabled={send.isPending || empty}>
							{send.isPending && <Loader2Icon className="animate-spin" />}
							{t`Subscribe`}
						</Button>
					</div>
					{error !== undefined && (
						<p
							id="welcome-newsletter-error"
							role="alert"
							className="text-sm text-destructive"
						>
							{error}
						</p>
					)}
					<p className="text-sm text-muted-foreground">
						{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						<Trans>
							By subscribing, you agree to receive emails from TransitionZero,
							including our newsletter, product updates and tips. You can
							unsubscribe at any time. Read our{" "}
							<a
								href={PRIVACY_URL}
								target="_blank"
								rel="noopener noreferrer"
								className="text-info underline"
							>
								privacy policy
							</a>
							.
						</Trans>
						{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					</p>
				</form>
			) : (
				<div className="flex flex-col gap-2">
					<p className="font-medium">{t`Email address`}</p>
					<p className="flex h-10 items-center gap-2 rounded-md bg-success/12 px-3">
						<CheckIcon className="size-4 shrink-0 text-success" />
						{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						<Trans>
							<span className="font-medium text-success">Subscribed</span> as{" "}
							{subscribed}
						</Trans>
						{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					</p>
					<p className="text-sm text-muted-foreground">
						{t`You can unsubscribe from any of our emails at any time.`}
					</p>
				</div>
			)}
		</>
	);
}

function StartStep({
	view,
	refusal,
	disabled,
	onEdit,
}: {
	view: WelcomeChoices;
	refusal: string | undefined;
	disabled: boolean;
	onEdit: (step: number) => void;
}) {
	const { t } = useLingui();
	const highs = useHighsName();
	const rows = [
		{
			name: t`Solvers`,
			value: view.gurobi === "ready" ? `${highs}, Gurobi` : highs,
			step: SOLVER,
		},
		{ name: t`Data folder`, value: <code>{view.folder}</code>, step: DATA },
		{
			name: t`AI agents`,
			value: view.aiClients ? t`On` : t`Off`,
			step: AI_CLIENTS,
		},
		...(view.usageData === undefined
			? []
			: [
					{
						name: t`Usage data`,
						value: view.usageData ? t`On` : t`Off`,
						step: DATA,
					},
				]),
	];
	return (
		<>
			<StepHeading title={t`You're set up`} />
			<div className="overflow-hidden rounded-lg border">
				<table className="w-full">
					<tbody className="divide-y">
						{rows.map(({ name, value, step }) => (
							<tr key={name} aria-label={name}>
								<th
									scope="row"
									className="w-48 px-5 py-3 text-start font-normal text-muted-foreground"
								>
									{name}
								</th>
								<td className="py-3">{value}</td>
								<td className="px-5 py-3 text-end">
									<Button
										variant="link"
										className="h-auto p-0 text-info underline"
										disabled={disabled}
										onClick={() => onEdit(step)}
									>
										{t`Change`}
									</Button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{view.changes.length > 0 && (
				<Note>
					{t`Conductor restarts its server to use these settings. It takes a few seconds, and you don't need to quit the app.`}
				</Note>
			)}
			{refusal !== undefined && (
				<p role="alert" className="text-sm text-destructive">
					{refusal}
				</p>
			)}
		</>
	);
}
