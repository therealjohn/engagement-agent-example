param location string
param tags object = {}
param resourceToken string
param engagementStorageAccountName string
param foundryAccountName string
param foundryProjectName string
param projectEndpoint string
param agentName string
param dailyReviewEnabled string
param dailyReviewCron string
param dailyReviewTimeZone string
param runMaxSeconds string

var roles = {
  blobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  tableDataContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
  queueDataContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  azureAiUser: '53ca6127-db72-4b80-b1b0-d745d6d5456d'
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-worker-${resourceToken}'
  location: location
  tags: tags
}

resource engagementStorage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: engagementStorageAccountName
}

resource foundryAccount 'Microsoft.CognitiveServices/accounts@2025-04-01-preview' existing = {
  name: foundryAccountName

  resource project 'projects' existing = {
    name: foundryProjectName
  }
}

resource hostStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stfunc${resourceToken}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobService 'blobServices' = {
    name: 'default'

    resource packages 'containers' = {
      name: 'function-packages'
      properties: { publicAccess: 'None' }
    }
  }
}

// The timer host needs Blob Data Owner; it also covers access to the deployment package.
resource hostStorageAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: hostStorage
  name: guid(hostStorage.id, identity.id, roles.blobDataOwner)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataOwner)
  }
}

resource engagementStorageAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in [roles.tableDataContributor, roles.queueDataContributor]: {
    scope: engagementStorage
    name: guid(engagementStorage.id, identity.id, role)
    properties: {
      principalId: identity.properties.principalId
      principalType: 'ServicePrincipal'
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
    }
  }
]

resource agentAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: foundryAccount::project
  name: guid(foundryAccount::project.id, identity.id, roles.azureAiUser)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.azureAiUser)
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'plan-worker-${resourceToken}'
  location: location
  tags: tags
  kind: 'functionapp'
  sku: {
    name: 'FC1'
    tier: 'FlexConsumption'
  }
  properties: {
    reserved: true
  }
}

resource app 'Microsoft.Web/sites@2024-04-01' = {
  name: 'func-worker-${resourceToken}'
  location: location
  tags: union(tags, { 'azd-service-name': 'worker' })
  kind: 'functionapp,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${hostStorage.properties.primaryEndpoints.blob}${hostStorage::blobService::packages.name}'
          authentication: {
            type: 'UserAssignedIdentity'
            userAssignedIdentityResourceId: identity.id
          }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 40
        instanceMemoryMB: 2048
      }
      runtime: {
        name: 'node'
        version: '22'
      }
    }
  }
  dependsOn: [hostStorageAccess, engagementStorageAccess, agentAccess]
}

resource appSettings 'Microsoft.Web/sites/config@2024-04-01' = {
  parent: app
  name: 'appsettings'
  properties: {
    AzureWebJobsStorage__accountName: hostStorage.name
    AzureWebJobsStorage__credential: 'managedidentity'
    AzureWebJobsStorage__clientId: identity.properties.clientId
    EngagementQueue__queueServiceUri: engagementStorage.properties.primaryEndpoints.queue
    EngagementQueue__credential: 'managedidentity'
    EngagementQueue__clientId: identity.properties.clientId
    AZURE_CLIENT_ID: identity.properties.clientId
    ENGAGEMENT_TABLE_ENDPOINT: engagementStorage.properties.primaryEndpoints.table
    ENGAGEMENT_QUEUE_ENDPOINT: engagementStorage.properties.primaryEndpoints.queue
    FOUNDRY_PROJECT_ENDPOINT: projectEndpoint
    AGENT_NAME: agentName
    DAILY_REVIEW_ENABLED: dailyReviewEnabled
    DAILY_REVIEW_CRON: dailyReviewCron
    DAILY_REVIEW_TIME_ZONE: dailyReviewTimeZone
    RUN_MAX_SECONDS: runMaxSeconds
  }
}

output appName string = app.name
