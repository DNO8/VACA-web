# Manual PowerShell checks for the retained candidate

Run the three blocks below **in order, in the same PowerShell window, from the repository root**. Use the existing Node installation, dependencies and Chrome. Do not install anything, start a development server, change execution policy, disable browser sandboxing, or select a real browser profile.

These are supplemental human-run checks. The parent already passed the relevant browser tests and TypeScript. The isolated verifier did not complete its three browser tests because Chrome failed to launch; its correction typecheck exceeded its execution window. This manual run does not retry that verifier, produce its canonical receipt, erase those failures, or release the rejected native review. It does not reopen earlier unrelated work.

## 1. Check the candidate and prepare local logs

Expected commit: `47dee66ae0ab4476e2a0aa5c623c7e1523f5360e`.

If this block reports an error, stop and send that error. Do not reset, restore or clean the repository to make the check pass. Documentation-only changes are allowed; source, test and relevant configuration changes are not.

```powershell
Get-Command git -CommandType Application -ErrorAction Stop | Out-Null
Get-Command node -CommandType Application -ErrorAction Stop | Out-Null

$head = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $head -ne '47dee66ae0ab4476e2a0aa5c623c7e1523f5360e') {
    throw 'Unexpected candidate or Git failure. Stop and share the output.'
}
$sourceChanges = git status --porcelain --untracked-files=all -- src tests package.json pnpm-lock.yaml tsconfig.json next-env.d.ts playwright.d1.config.ts
if ($LASTEXITCODE -ne 0 -or $sourceChanges) {
    throw 'Source/test/configuration changes or Git failure. Stop; do not reset files.'
}
if (-not (Test-Path -LiteralPath 'node_modules/@playwright/test/cli.js') -or
    -not (Test-Path -LiteralPath 'node_modules/typescript/bin/tsc')) {
    throw 'Required installed runner is missing. Stop; do not install dependencies.'
}

$runDir = Join-Path $env:TEMP ('d1-manual-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runDir -ErrorAction Stop | Out-Null
@("candidate=$head", "powershell=$($PSVersionTable.PSVersion)") |
    Tee-Object -FilePath (Join-Path $runDir 'context.txt')
node --version | Tee-Object -FilePath (Join-Path $runDir 'context.txt') -Append
if ($LASTEXITCODE -ne 0) { throw 'Node did not start successfully. Stop.' }
Write-Output "Logs: $runDir"
```

Do not edit source, tests, dependencies or configuration between these blocks.

## 2. Run the three browser checks once

The executable below is the already-provisioned Chrome used by the parent. If it is unavailable, report that rather than installing a browser or changing launch flags. The fixture creates fresh browser state, keeps Chromium sandboxing enabled, blocks service workers and aborts unexpected page traffic. Financial/configuration ports are synthetic; no real wallet, backend or payment is used.

The existing D1 configuration retains one worker, zero retries, fail-fast behavior and its existing deadlines. Do not change them. A first failure may leave the other two tests unexecuted; that is not a three-test pass.

```powershell
$chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
if (-not (Test-Path -LiteralPath $chrome -PathType Leaf)) {
    throw 'The provisioned Chrome executable is missing. Report this; do not install or bypass the sandbox.'
}
$previousBrowser = $env:D1_TEST_BROWSER
try {
    $env:D1_TEST_BROWSER = $chrome
    $LASTEXITCODE = $null
    node node_modules/@playwright/test/cli.js test --config playwright.d1.config.ts tests/d1/donation-flow-browser.spec.ts:292 tests/d1/donation-flow-browser.spec.ts:513 tests/d1/donation-flow-browser.spec.ts:598 2>&1 |
        Tee-Object -FilePath (Join-Path $runDir 'browser.log')
    $browserExit = $LASTEXITCODE
    if ($null -eq $browserExit) { throw 'No browser runner exit code was captured. Report this as incomplete.' }
    "browser_exit_code=$browserExit" |
        Tee-Object -FilePath (Join-Path $runDir 'browser.log') -Append
} finally {
    $env:D1_TEST_BROWSER = $previousBrowser
}
```

Expected selection on this exact commit:

- `winning Pool A sends observe independently, once per batch and within the panel lifetime`
- `native profile selection is keyboard operable, locked during work, and recovers only its retained scope`
- `donor status requires a new explicit observation, not a hash-only claim or restored cache`

A complete pass requires **3 passed**, no skipped/unexecuted tests, and `browser_exit_code=0`. If launch or a test fails, retain the log and do not rerun or change browser settings. The separate TypeScript check below may still run after the browser command has finished.

## 3. Run TypeScript once

This is the existing documented full-project check, not a new scoped configuration or replacement harness. It performs no application execution or network payment. A successful run normally prints no diagnostics.

```powershell
$LASTEXITCODE = $null
node node_modules/typescript/bin/tsc --noEmit --incremental false 2>&1 |
    Tee-Object -FilePath (Join-Path $runDir 'typescript.log')
$typecheckExit = $LASTEXITCODE
if ($null -eq $typecheckExit) { throw 'No TypeScript exit code was captured. Report this as incomplete.' }
"typescript_exit_code=$typecheckExit" |
    Tee-Object -FilePath (Join-Path $runDir 'typescript.log') -Append
Write-Output "Share the three text files from: $runDir"
```

A complete pass requires `typescript_exit_code=0`. If you interrupt a command or PowerShell stops before its exit-code line, report it as interrupted/incomplete, not passed. Do not rerun a failed check automatically.

## What to send back

Send `context.txt`, `browser.log` and `typescript.log` from the printed temporary directory, or paste their complete text. Include any PowerShell error that prevented a log or exit-code line from being written. Do not send environment dumps, `.env` files, credentials, real browser profiles or unrelated files. These are combined PowerShell-rendered logs, not byte-exact separated stdout/stderr or native verifier receipts.

The logs will be assessed as **manual evidence for the named commit**. A green result does not disprove the separate `REG-001` finding, approve the candidate, restore correction budget, or authorize maintenance/publication. The stopped native review and independent evidence gaps remain explicitly tracked.

## Existing project references

- [Offline commands and browser isolation](../../docs/d1-first-donation-flow.md#offline-checks)
- [D1 test configuration](../../playwright.d1.config.ts)
- [Browser tests and fixture](../../tests/d1/donation-flow-browser.spec.ts)
- [Separate maintenance authorization blocker](rejected-validator-maintenance-handoff.md)
