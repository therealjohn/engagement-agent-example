// Editable infrastructure for an existing Foundry project. The account and
// project are referenced only. ACR behavior was selected when this file was
// generated, so the graph contains no runtime mode switch.

targetScope = 'subscription'

type deploymentType = {
  name: string
  model: {
    name: string
    format: string
    version: string
  }
  sku: {
    name: string
    capacity: int
  }
}

param projectResourceId string
param deployments deploymentType[] = []
param projectEndpoint string
param resourceGroupName string
param location string
param resourceTokenSalt string = ''
param tags object = {}
@allowed([
  'none'
  'reuse-connect'
  'already-connected'
])
param monitoringMode string = 'none'
param applicationInsightsResourceId string = ''
param monitoringCreateConnection bool = true
param monitoringConnectionName string = ''
param environmentName string

@description('Name of the hosted agent called by the web app and worker.')
param agentName string = 'persistent-agent-example'

@description('Image azd last deployed to the web app (SERVICE_WEB_IMAGE_NAME). Empty before the first deploy.')
param webImageName string = ''

@description('Enable the worker daily review on its first seed only. Disable the legacy routine before enabling.')
@allowed(['false', 'true'])
param dailyReviewEnabled string = 'false'

@description('Cron expression used when the worker first seeds the daily review.')
param dailyReviewCron string = '0 8 * * 1-5'

@description('IANA time zone used when the worker first seeds the daily review.')
param dailyReviewTimeZone string = 'America/New_York'

@description('Maximum time for a run, in seconds.')
param runMaxSeconds string = '300'

var projectIdParts = split(projectResourceId, '/')
var projectSubscriptionId = projectIdParts[2]
var projectResourceGroupName = projectIdParts[4]
var accountName = projectIdParts[8]
var projectName = projectIdParts[10]
var createAdjunctGroup = false

resource foundryAccount 'Microsoft.CognitiveServices/accounts@2025-04-01-preview' existing = {
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  name: accountName

  resource project 'projects' existing = {
    name: projectName
  }
}

var accountSubdomain = !empty(foundryAccount.properties.?customSubDomainName)
  ? foundryAccount.properties.customSubDomainName
  : first(split(last(split(projectEndpoint, '://')), '.'))

module projectIdentityValidation 'modules/foundry-project-identity.bicep' = {
  name: 'foundry-project-identity-${uniqueString(deployment().name, projectResourceId)}'
  params: {
    projectResourceId: projectResourceId
    projectEndpoint: projectEndpoint
  }
}

resource adjunctResourceGroup 'Microsoft.Resources/resourceGroups@2021-04-01' = if (createAdjunctGroup) {
  name: resourceGroupName
  location: location
  tags: tags
  dependsOn: [projectIdentityValidation]
}

module projectResources 'modules/foundry-project.bicep' = {
  name: 'foundry-project-resources'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    accountName: accountName
    projectName: projectName
    deployments: deployments
  }
  dependsOn: [projectIdentityValidation]
}

module monitoring 'modules/monitoring.bicep' = if (monitoringMode != 'none') {
  name: 'foundry-monitoring'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    mode: monitoringMode
    location: location
    tags: tags
    projectResourceId: projectResourceId
    applicationInsightsResourceId: applicationInsightsResourceId
    createConnection: monitoringCreateConnection
    existingConnectionName: monitoringConnectionName
    environmentName: contains(tags, 'azd-env-name') ? string(tags['azd-env-name']) : ''
    resourceTokenSalt: resourceTokenSalt
  }
  dependsOn: [projectIdentityValidation, adjunctResourceGroup]
}

module engagementStorage 'modules/engagement-storage.bicep' = {
  name: 'engagement-storage'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    location: location
    tags: tags
    resourceToken: uniqueString(projectResourceId, environmentName)
    principalId: deployer().objectId
  }
}

module web 'modules/web.bicep' = {
  name: 'engagement-web'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    location: location
    tags: tags
    resourceToken: uniqueString(projectResourceId, environmentName)
    storageAccountName: engagementStorage.outputs.name
    foundryAccountName: accountName
    projectEndpoint: projectEndpoint
    agentName: agentName
    allowedUserObjectId: deployer().objectId
    imageName: webImageName
  }
}

module worker 'modules/worker.bicep' = {
  name: 'engagement-worker'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    location: location
    tags: tags
    resourceToken: uniqueString(projectResourceId, environmentName)
    engagementStorageAccountName: engagementStorage.outputs.name
    foundryAccountName: accountName
    foundryProjectName: projectName
    projectEndpoint: projectEndpoint
    agentName: agentName
    dailyReviewEnabled: dailyReviewEnabled
    dailyReviewCron: dailyReviewCron
    dailyReviewTimeZone: dailyReviewTimeZone
    runMaxSeconds: runMaxSeconds
  }
}

output webUri string = web.outputs.uri
output webRegistryEndpoint string = web.outputs.registryEndpoint
output webAppName string = web.outputs.appName
output webIdentityClientId string = web.outputs.identityClientId
output workerAppName string = worker.outputs.appName
output workerResourceGroup string = projectResourceGroupName

output engagementStorageAccount string = engagementStorage.outputs.name
output engagementStorageAccountId string = engagementStorage.outputs.id
output engagementTableEndpoint string = engagementStorage.outputs.tableEndpoint
output engagementBlobEndpoint string = engagementStorage.outputs.blobEndpoint
output engagementQueueEndpoint string = engagementStorage.outputs.queueEndpoint

output AZURE_AI_PROJECT_ID string = projectResourceId
output AZURE_AI_ACCOUNT_NAME string = accountName
output AZURE_AI_PROJECT_NAME string = projectName
output AZURE_OPENAI_ENDPOINT string = 'https://${accountSubdomain}.openai.azure.com/'
output FOUNDRY_PROJECT_ENDPOINT string = projectEndpoint
output AZURE_FOUNDRY_RESOURCE_GROUP string = createAdjunctGroup ? resourceGroupName : ''
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = ''
output AZURE_CONTAINER_REGISTRY_RESOURCE_ID string = ''
output AZURE_AI_PROJECT_ACR_CONNECTION_NAME string = projectResources.outputs.acrConnectionName
output AZD_FOUNDRY_ACR_MODE string = 'none'
output AZURE_APPLICATION_INSIGHTS_RESOURCE_ID string = monitoringMode != 'none' ? monitoring!.outputs.applicationInsightsResourceId : ''
output AZURE_APPLICATION_INSIGHTS_APP_ID string = monitoringMode != 'none' ? monitoring!.outputs.applicationInsightsAppId : ''
output AZURE_LOG_ANALYTICS_WORKSPACE_RESOURCE_ID string = monitoringMode != 'none' ? monitoring!.outputs.logAnalyticsWorkspaceResourceId : ''
output AZURE_AI_PROJECT_APPINSIGHTS_CONNECTION_NAME string = monitoringMode != 'none' ? monitoring!.outputs.projectConnectionName : ''
output AZD_FOUNDRY_MONITORING_MODE string = monitoringMode
