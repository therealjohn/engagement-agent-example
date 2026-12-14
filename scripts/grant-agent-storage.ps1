# azd postdeploy hook: let the deployed agent's identity read and write engagement storage.
# Foundry creates the agent identity at deploy time, so Bicep can't grant these roles during provision.
$ErrorActionPreference = 'Stop'

$storageId = $env:engagementStorageAccountId
if (-not $storageId) {
    Write-Host 'engagementStorageAccountId is not set; run azd provision first. Skipping.'
    exit 0
}

$agentName = Get-ChildItem env: |
    Where-Object { $_.Name -match '^AGENT_.+_NAME$' -and $_.Name -notmatch '_BOT_NAME$' } |
    Select-Object -First 1 -ExpandProperty Value
if (-not $agentName) { $agentName = 'persistent-agent-example' }

$url = "$($env:FOUNDRY_PROJECT_ENDPOINT)/agents/$($agentName)?api-version=v1"
$principalId = $null
foreach ($attempt in 1..6) {
    $principalId = az rest --method GET --url $url --resource https://ai.azure.com `
        --query instance_identity.principal_id --output tsv 2>$null
    if ($LASTEXITCODE -eq 0 -and $principalId) { break }
    Write-Host "Waiting for the identity of agent $agentName..."
    Start-Sleep -Seconds 10
}
if (-not $principalId) { throw "Could not read the identity of agent $agentName from $url." }

$assignments = @(
    @{ Role = 'Storage Table Data Contributor'; Scope = $storageId }
    @{ Role = 'Storage Blob Data Contributor'; Scope = $storageId }
)
if ($env:engagementQueueEndpoint) {
    $assignments += @{ Role = 'Storage Queue Data Message Sender'; Scope = "$storageId/queueServices/default/queues/wake" }
}
foreach ($assignment in $assignments) {
    $role = $assignment.Role
    $scope = $assignment.Scope
    $existing = az role assignment list --scope $scope `
        --query "[?principalId=='$principalId' && roleDefinitionName=='$role'] | [0].id" --output tsv
    if ($LASTEXITCODE -ne 0) { throw "Could not check the $role role assignment at $scope." }
    if ($existing) {
        Write-Host "Agent $agentName already has $role."
        continue
    }
    az role assignment create --assignee-object-id $principalId --assignee-principal-type ServicePrincipal `
        --role $role --scope $scope --output none
    if ($LASTEXITCODE -ne 0) { throw "Could not assign $role. You need Owner or User Access Administrator on the resource group." }
    Write-Host "Granted $role to agent $agentName ($principalId)."
}