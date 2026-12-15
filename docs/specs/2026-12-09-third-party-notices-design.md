# Third-party notices

Each artifact Conductor ships carries a `THIRD_PARTY_NOTICES.txt` that is built from what
that artifact holds, at build time, never from a developer's environment. This document
describes how each notices file is built and where the licence texts come from.

## The files

| Artifact | File | Written by |
| --- | --- | --- |
| Wheel and web interface | `THIRD_PARTY_NOTICES.txt` in the frontend build | `frontend/scripts/third-party-notices.ts`, a Vite plugin |
| Docker image | `/app/THIRD_PARTY_NOTICES.txt` | `backend/ci_scripts/write_third_party_notices.py --debian-packages`, in the `Dockerfile` |
| Desktop app, Python and web interface | `resources/payload/THIRD_PARTY_NOTICES.txt` | `write_third_party_notices.py`, step 4b of `desktop/scripts/payload.ts` |
| Desktop app, the shell | `resources/THIRD_PARTY_NOTICES.txt` | `desktop/scripts/third-party-notices.ts`, electron-builder's `afterPack` hook |

The desktop's shell file names the payload's file, which sits beside it.

## Licence texts and the manifest

`backend/ci_scripts/licence_texts/` holds one file for each licence text, named by its
exact SPDX id (`MIT.txt`), or `LicenseRef-<name>.txt` when SPDX has no id for it. A notices
file prints each text it needs once, and each entry names the id it uses.

`licence_texts/manifest.json` records:

- `texts`: for each text file, its upstream source, the version or tag it was taken at,
  and its SHA-256.
- `packages`: a licence text for a package that ships no licence file, pinned to one
  version. An entry either names a text file of its own (`file`) or an SPDX id and the
  copyright holder the package declares, which replaces the `<year> <copyright holders>`
  line of that text. A package of any other version gets no text from the entry.
- `electron`: the Electron version, and the files beside Electron that Electron's own
  licence files cover, by platform.
- `native`: each other native file beside Electron, with its project, the version or
  commit it was built from, its licence, its copyright holder and its source.
- `unresolved`: native files that ship with no recorded licence text, by platform.
- `appimage`: the files electron-builder's AppImage target adds after `afterPack` runs,
  and the electron-builder version they come with. Each component has its project, the
  Ubuntu package version or commit it was built from, its licence as its authors wrote
  it, its copyright holders, its source and, for the runtime, the code built into it.
  The source of each GPL or LGPL component is the release `appimage-sources-eb<version>`
  of this repository, named for the electron-builder version. It holds the Ubuntu source
  package of each component.
- `duckdb_extensions`: DuckDB's postgres extension, keyed by the extension version that
  DuckDB writes into the extension's footer, with the DuckDB version and what it includes.

A file name in `electron`, `native` and `unresolved` may hold `*`, which matches any text.

## Python environments

`write_third_party_notices.py` runs with the shipped environment's own Python. Beyond the
licence files each installed package ships, it adds:

- **Native libraries bundled in an LGPL package.** `BUNDLED_LIBRARIES` matches each file
  in psycopg-binary's `.libs` or `.dylibs` folder by name, first match first, to its
  project and an SPDX licence expression. A file that no pattern matches is listed under
  "Unresolved". The Kerberos libraries take the NOTICE of the release that the package's
  libraries name (`krb5-1.15.1`), as the wheels for each platform bundle a different
  release. With no single release found, they are listed under "Unresolved".
- **LGPL libraries inside another package.** `INNER_LGPL_LIBRARIES` names GEOS inside
  shapely. The version is read from the library's own bytes (`3.13.1-CAPI-`), because the
  Windows file names hold none. The entry gives the source at that version and how to
  build shapely against another GEOS.
- **Recorded texts.** A package with no licence file takes the manifest's text when its
  version matches. Otherwise it is listed under "Unresolved" with the version the
  manifest records.
- **Debian packages.** With `--debian-packages`, `dpkg-query` lists each installed Debian
  package and its version, and the section names `/usr/share/doc/<package>/copyright`,
  which the base image keeps. The `Dockerfile` runs the step after the last
  `apt-get install`.

## The web interface

The Vite plugin fails the build on a bundled npm package with no licence file, unless the
manifest records a text for that package's version.

## The desktop shell

The `afterPack` hook runs after electron-builder has packed the app and copied the
payload, and before it signs the app, so the file is part of the signed app. It reads:

- **Node packages** from `resources/app.asar`, with an asar reader of its own: every
  `node_modules/<name>/package.json` and the licence files beside it. A new production
  dependency therefore appears with no manual step. A package with no licence file fails
  the build unless the manifest records a text for its version.
- **Native files** beside Electron: the entries of `Contents/Frameworks` on macOS, the
  `.dll` files on Windows and the `.so` files on Linux. Each must match an `electron`,
  `native` or `unresolved` entry for the platform, or the build fails.
- **The Electron version** from electron-builder. The build fails when it differs from
  the manifest's.
- **DuckDB's postgres extension**, only when `payload/python/duckdb-extensions` holds it.
  A signed macOS build removes that folder before packaging, so its notices name no
  extension. The build fails on an extension whose version the manifest does not record.
- **The AppImage files**, each with its licence, from the manifest when the build has the
  AppImage target.

## The AppImage sources release

An electron-builder upgrade needs a new sources release before it merges:

1. Find the Ubuntu version of each GPL and LGPL library in the new AppImage toolset.
2. Download each source package (`.dsc`, `.orig.tar.*` and the Debian changes) from
   Launchpad, and check it against the digests in its `.dsc`.
3. Create the release `appimage-sources-eb<version>` with those files and a `SHA256SUMS`
   file. Pass `--latest=false`, so that GitHub's latest release stays the newest version
   of Conductor.
4. Update the `appimage` entries in the manifest.

Keep the sources releases of earlier versions, because AppImages already published link
to them.

## How a version change is caught

`backend/tests/test_licence_texts_manifest.py` fails when:

- a text file's SHA-256 differs from the manifest's, or a text file has no entry;
- the manifest names a licence id with no text;
- a recorded package text is for a version the lock files do not hold
  (`backend/uv.lock`, `desktop/pnpm-lock.yaml`, `frontend/pnpm-lock.yaml`);
- the Electron or electron-builder version differs from `desktop/package.json`;
- a GPL or LGPL AppImage component links to the sources release of another
  electron-builder version;
- the DuckDB version of an extension entry differs from `backend/uv.lock`.

At build time the writers fail, or list the component as unresolved, on any version the
manifest does not record.
