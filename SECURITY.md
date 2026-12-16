# Security policy

## Reporting a vulnerability

Do not open a public issue or a discussion for a security problem. Use GitHub private
vulnerability reporting instead:
[**Report a vulnerability**](https://github.com/transition-zero/tz-ps-conductor/security/advisories/new),
which is also the button on the repository's **Security** tab. The report stays private
between you and the maintainers until we publish an advisory, and we take no report by
email.

Tell us what you found, which version or commit you found it on, and how to reproduce it.
A proof of concept helps, but do not run one against anyone else's system.

We aim to acknowledge a report in three working days, and to tell you what we plan to do
in ten. We will keep you up to date in that private thread while we work on a fix. We will
credit you in the advisory unless you would rather we did not.

## Supported versions

Conductor is beta software with no release branches. A fix goes to `main`, and only the
newest release and the newest nightly pre-release carry it. We publish no fix for an
older release.

## Software bill of materials

Each release and each nightly pre-release carries a CycloneDX JSON software bill of
materials (SBOM) for the wheel and for each desktop installer. Each one is an asset of
the [GitHub release](https://github.com/transition-zero/tz-ps-conductor/releases), named
after the file it describes with `.cdx.json` added, such as
`tz_ps_conductor-1.2.0-py3-none-any.whl.cdx.json`.

- The wheel's SBOM lists the Python packages that `backend/uv.lock` pins and the npm
  packages of the bundled web app.
- An installer's SBOM lists the Python and the Python packages the installer carries, the
  npm packages of the web app and the desktop shell, and Electron.
- The installer's HiGHS solver is TZ-HiGHS, TransitionZero's build of HiGHS from
  [its GitHub release](https://github.com/transition-zero/TZ-HiGHS/releases), so it is
  named `pkg:generic/transition-zero/tz-highspy`. The SBOM lists the upstream HiGHS
  release it is built from as a component within it.

Each entry names the package's version and its package URL (purl), so a scanner such as
Grype or OSV-Scanner can check a release without rebuilding it.

## Scope

Conductor is a server. One process serves the web app and its API, keeps every version of
a network in a git repository or in PostgreSQL, reads and writes an object store, runs a
solver in a child process, and imports a network file that a user supplies. It also ships
as an Electron desktop app that runs the same server. Each of those is in scope.

Reports we particularly want:

- A network file whose import runs code, writes outside the storage root, or claims
  memory or disk without a bound. The server limits the upload size and deletes the file
  when the import ends, so a path through either is a report.
- An API request that reads or writes a path outside the storage root, through a project
  name, a network name or a file name that it does not clean.
- An expression that a user saves and that the evaluator runs as something other than
  arithmetic over the network's own values.
- A workflow step, a solver option or a config value that starts a command the user did
  not ask for.
- A path through the desktop shell that lets the page in the window reach the file system
  or start a process.
- A credential in a place another person reads, such as the PostgreSQL password from
  `PGPASSWORD`, in a log file, an API response or an exported file.
- A dependency vulnerability that Conductor is exposed to through the way it calls that
  dependency.

## What is not a vulnerability

**Conductor authenticates nobody.** Whoever reaches the API can create, read, solve and
delete everything on that server. `http_server.allowed_origins` controls which web origins
a browser may call it from, and nothing more. That is the design: Conductor serves one
person on their own machine, or a deployment behind an identity-aware proxy that
authenticates for it. Reaching another person's data on a server that is open to more than
one person is not a report. It is the reason that server must not be open.

A server listening on a loopback address refuses a request whose `Host` is not a loopback
name, and a change sent from another website, so a report of a way past either check is
in scope.

A wrong optimisation result is a bug, not a vulnerability. Report it as a normal issue, so
we can fix it in the open.
