# Manual checks for the Sienna framework

Three checks need a person. No test can make them. Each check below says who does it, what they follow and what they record. A check that nobody has done is not done, and this page records no result.

## 1. Two external Sienna users bring their own documents

**Who.** The user-validation owner, and two Sienna users outside the team who each have a system document of their own.

**When.** Twice. The first time is after import, edit and write work. The second time is after solving works. A failure at the first time changes the scope of the work before the solver is built.

**Steps for each user.**

1. Give the user the [how-to](how-to.md) and a machine that follows its first section.
2. First time: the user imports their document, edits one value and writes the network to a new document.
3. Second time: the user imports their document, solves it and reads the results.
4. The user opens the written document, or the results, and looks for anything that was in their document and is now missing or changed. They check at least: the components and their names, the ids, the units attributes, the series, the forecasts, and the system name and frequency.
5. The user reports whether anything was lost.

**What to record.** For each user and each time: the date, the document (name and size, not its content), the version of Composer, the steps the user took, and what the user reports. The user-validation owner records each report before the next piece of work starts.

**Passes when** both users report that nothing in their document was lost, at both times.

## 2. A new modeller reaches a solved network from the how-to

**Who.** A modeller who has not used Composer, and one observer.

**Setup.** A machine with no Composer checkout, no Julia and no `~/tz-ps-composer` folder.

**Steps.**

1. The observer gives the modeller the [how-to](how-to.md) and nothing else. The observer answers no question about Composer.
2. The modeller follows the how-to to a solved `c_sys5` network, from Python or over HTTP.
3. The observer notes each step where the modeller stops, asks for help, or does something the how-to does not say.
4. The modeller reads the objective of the solved network.

**What to record.** The date, the machine, the time each step took (provisioning takes about 20 to 25 minutes), and the list of steps where the modeller needed help.

**Passes when** the modeller reaches a solved `c_sys5` network and the list of steps where they needed help is empty. A release of the Sienna framework is not complete until this check passes.

## 3. Benchmark review of the `c_sys5` differences

**Who.** The benchmark team.

**Steps.**

1. Run the [notebook](c_sys5_in_sienna_and_pypsa.ipynb), or solve `c_sys5` in Sienna and in PyPSA through Composer in another way.
2. Join the two results frames on snapshot and generator name, and do the same for the line flows and the objective.
3. List every result that differs between the two frames by more than 1e-9.
4. For each result on the list, find its row in [known differences](known-differences.md) and read the explanation.
5. If a result has no row, or two rows explain it, correct the page before the review ends.

**What to record.** The date, the versions of the Julia packages (from the solved network's metadata), the list of results that differ, and the row that explains each one.

**Passes when** every result that differs has one explanation on the page. If no result differs, the page must say so, as it does now.
