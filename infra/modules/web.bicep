// Stage 7 web app: one Azure Container App that serves the React client and the
// Node API. The API reads and writes the engagement tables and calls the agent,
// all with a user-assigned managed identity. Built-in auth signs users in with
// Entra ID and only lets the person who deployed the app through.

param location string
param tags object = {}
param resourceToken string

@description('Name of the engagement storage account the agent uses.')
param storageAccountName string

@description('Name of the Foundry account that hosts the agent.')
param foundryAccountName string

param projectEndpoint string
param agentName string

@description('Object ID of the only user allowed to sign in. The person running azd by default.')
param allowedUserObjectId string

@description('Image azd last deployed. Reprovisioning keeps it instead of resetting to the placeholder.')
param imageName string = ''

var appName = 'ca-web-${resourceToken}'
var placeholderImage = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
var roles = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
  tableDataContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
  blobDataContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
  queueMessageSender: 'c6a89b2d-59bc-44d0-9896-0f6e12d7b80a'
  azureAiUser: '53ca6127-db72-4b80-b1b0-d745d6d5456d'
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-web-${resourceToken}'
  location: location
  tags: tags
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'crweb${resourceToken}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-web-${resourceToken}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-web-${resourceToken}'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName

  resource queueService 'queueServices' existing = {
    name: 'default'

    resource wake 'queues' existing = {
      name: 'wake'
    }
  }
}

resource foundryAccount 'Microsoft.CognitiveServices/accounts@2025-04-01-preview' existing = {
  name: foundryAccountName
}

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, identity.id, roles.acrPull)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
  }
}

resource tableAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, identity.id, roles.tableDataContributor)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.tableDataContributor)
  }
}

resource blobAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, identity.id, roles.blobDataContributor)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}

resource wakeAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage::queueService::wake
  name: guid(storage::queueService::wake.id, identity.id, roles.queueMessageSender)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.queueMessageSender)
  }
}

// Lets the web app create conversations and call the agent.
resource agentAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: foundryAccount
  name: guid(foundryAccount.id, identity.id, roles.azureAiUser)
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.azureAiUser)
  }
}

// The app URL is known before the app exists, so the registration can be created first.
var webUri = 'https://${appName}.${environment.properties.defaultDomain}'

module registration 'web-app-registration.bicep' = {
  name: 'web-app-registration'
  params: {
    uniqueName: 'engagement-web-${resourceToken}'
    displayName: 'Engagement agent web (${resourceToken})'
    webUri: webUri
    identityPrincipalId: identity.properties.principalId
  }
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: appName
  location: location
  tags: union(tags, { 'azd-service-name': 'web' })
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    managedEnvironmentId: environment.id
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
      }
      registries: [
        {
          server: registry.properties.loginServer
          identity: identity.id
        }
      ]
      secrets: [
        // Built-in auth reads this setting to sign in to the app registration with the managed identity.
        {
          name: 'override-use-mi-fic-assertion-client-id'
          value: identity.properties.clientId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'web'
          image: empty(imageName) ? placeholderImage : imageName
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: 'PORT', value: '3000' }
            { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
            { name: 'ENGAGEMENT_TABLE_ENDPOINT', value: storage.properties.primaryEndpoints.table }
            { name: 'ENGAGEMENT_BLOB_ENDPOINT', value: storage.properties.primaryEndpoints.blob }
            { name: 'ENGAGEMENT_QUEUE_ENDPOINT', value: storage.properties.primaryEndpoints.queue }
            { name: 'FOUNDRY_PROJECT_ENDPOINT', value: projectEndpoint }
            { name: 'AGENT_NAME', value: agentName }
          ]
        }
      ]
      scale: { minReplicas: 0, maxReplicas: 1 }
    }
  }
  dependsOn: [acrPull, wakeAccess]
}

resource auth 'Microsoft.App/containerApps/authConfigs@2024-10-02-preview' = {
  parent: app
  name: 'current'
  properties: {
    platform: { enabled: true }
    globalValidation: {
      redirectToProvider: 'azureactivedirectory'
      unauthenticatedClientAction: 'RedirectToLoginPage'
    }
    identityProviders: {
      azureActiveDirectory: {
        enabled: true
        registration: {
          clientId: registration.outputs.clientId
          clientSecretSettingName: 'override-use-mi-fic-assertion-client-id'
          openIdIssuer: registration.outputs.openIdIssuer
        }
        validation: {
          defaultAuthorizationPolicy: {
            allowedPrincipals: { identities: [allowedUserObjectId] }
          }
        }
      }
    }
  }
}

output uri string = webUri
output registryEndpoint string = registry.properties.loginServer
output registryName string = registry.name
output appName string = app.name
output identityClientId string = identity.properties.clientId
output appRegistrationClientId string = registration.outputs.clientId
