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
- A credential in a place another person reads: the PostgreSQL password from `PGPASSWORD`,
  or the GitHub token that the release check takes from the GitHub CLI, in a log file, an
  API response or an exported file.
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
