[CmdletBinding()]
param(
    [switch]$Apply,
    [string]$Repo,
    [string]$ProjectOwner,
    [int]$ProjectNumber,
    [string[]]$Assignee,
    [switch]$SyncAssignees,
    [switch]$SyncContent,
    [switch]$Help
)

$ErrorActionPreference = "Stop"
$arguments = @((Join-Path $PSScriptRoot "github-bootstrap.mjs"), "board", "--powershell")
if ($Apply) { $arguments += "--apply" }
if ($Repo) { $arguments += @("--repo", $Repo) }
if ($ProjectOwner) { $arguments += @("--project-owner", $ProjectOwner) }
if ($PSBoundParameters.ContainsKey("ProjectNumber")) {
    $arguments += @("--project-number", [string]$ProjectNumber)
}
foreach ($entry in $Assignee) { $arguments += @("--assignee", $entry) }
if ($SyncAssignees) { $arguments += "--sync-assignees" }
if ($SyncContent) { $arguments += "--sync-content" }
if ($Help) { $arguments += "--help" }

& node @arguments
exit $LASTEXITCODE
