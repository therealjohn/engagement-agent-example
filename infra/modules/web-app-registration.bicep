// Entra app registration for the web app's built-in sign-in (Easy Auth).
// The app has no client secret. The web app's managed identity signs in to the
// registration through a federated identity credential instead.

extension microsoftGraphV1

@description('Tenant-unique name for the registration, for example engagement-web-<token>.')
param uniqueName string

param displayName string

@description('Public URL of the web app, without a trailing slash.')
param webUri string

@description('Principal ID of the user-assigned identity that signs in to this registration.')
param identityPrincipalId string

var loginEndpoint = environment().authentication.loginEndpoint
var graphAppId = '00000003-0000-0000-c000-000000000000'

resource graph 'Microsoft.Graph/servicePrincipals@v1.0' existing = {
  appId: graphAppId
}

var graphScopes = graph.oauth2PermissionScopes
var delegatedScopes = ['User.Read', 'openid', 'profile', 'offline_access']

resource app 'Microsoft.Graph/applications@v1.0' = {
  uniqueName: uniqueName
  displayName: displayName
  signInAudience: 'AzureADMyOrg'
  web: {
    redirectUris: ['${webUri}/.auth/login/aad/callback']
    implicitGrantSettings: { enableIdTokenIssuance: true }
  }
  requiredResourceAccess: [
    {
      resourceAppId: graphAppId
      resourceAccess: [
        for scope in delegatedScopes: {
          id: filter(graphScopes, s => s.value == scope)[0].id
          type: 'Scope'
        }
      ]
    }
  ]

  resource managedIdentityCredential 'federatedIdentityCredentials@v1.0' = {
    name: '${app.uniqueName}/miAsFic'
    audiences: ['api://AzureADTokenExchange']
    issuer: '${loginEndpoint}${tenant().tenantId}/v2.0'
    subject: identityPrincipalId
  }
}

resource servicePrincipal 'Microsoft.Graph/servicePrincipals@v1.0' = {
  appId: app.appId
}

output clientId string = app.appId
output openIdIssuer string = '${loginEndpoint}${tenant().tenantId}/v2.0'
