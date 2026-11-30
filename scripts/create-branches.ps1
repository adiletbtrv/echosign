[CmdletBinding()]
param(
    [switch]$Apply,
    [string]$Repo,
    [switch]$TaskBranches,
    [switch]$Help
)

$ErrorActionPreference = "Stop"
$arguments = @((Join-Path $PSScriptRoot "github-bootstrap.mjs"), "branches", "--powershell")
if ($Apply) { $arguments += "--apply" }
if ($Repo) { $arguments += @("--repo", $Repo) }
if ($TaskBranches) { $arguments += "--task-branches" }
if ($Help) { $arguments += "--help" }

& node @arguments
exit $LASTEXITCODE
