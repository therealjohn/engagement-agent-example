// Durable engagement data shared by the hosted agent, web app, and worker.
// Hosted sessions are temporary, so everything that must outlive a session lives here.

param location string
param tags object = {}
param resourceToken string

@description('Object ID of the person running azd. Gets data access for inspection and local runs. Empty to skip.')
param principalId string = ''

var tableNames = [
  // Stage 5: the agent's ledger.
  'accounts'
  'signals'
  'commitments'
  'followups'
  // Stage 7: CRM records shared with the web app, plus seed bookkeeping and chat threads.
  'contacts'
  'notes'
  'blockers'
  'labels'
  'followupsteps'
  'followupnotes'
  'attachments'
  'threads'
  'meta'
  // Stage 8: the Teams chat reference and recent Teams messages.
  'teams'
  // Stage 9: work scan state, handled source keys, and email drafts.
  'workcontext'
  // Step 11: one row per agent run, and claimed side effects.
  'runs'
  'effects'
  // Step 12: delete requests and their decisions.
  'pendingactions'
  // Step 13: background events, reminders, run coordination, and pause state.
  'inbox'
  'timers'
  'lease'
  'agentstate'
  // Step 14: durable scan checkpoints and per-source deduplication.
  'scans'
  'processed'
  // Step 16: idempotent outgoing Teams activity delivery.
  'outbox'
]
var containerNames = ['plans', 'attachments', 'logos', 'workscans']
var tableDataContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
var blobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
var queueDataContributor = '974c5e8b-45b9-4653-ba55-5f855dd0fb88'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'steng${resourceToken}'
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
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource tables 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = [
  for name in tableNames: {
    parent: tableService
    name: name
  }
]

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource containers 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = [
  for name in containerNames: {
    parent: blobService
    name: name
  }
]

resource queueService 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource wake 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {
  parent: queueService
  name: 'wake'
}

resource userTableAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  scope: storage
  name: guid(storage.id, principalId, tableDataContributor)
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', tableDataContributor)
  }
}

resource userBlobAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  scope: storage
  name: guid(storage.id, principalId, blobDataContributor)
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', blobDataContributor)
  }
}

resource userQueueAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  scope: storage
  name: guid(storage.id, principalId, queueDataContributor)
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', queueDataContributor)
  }
}

output name string = storage.name
output id string = storage.id
output tableEndpoint string = storage.properties.primaryEndpoints.table
output blobEndpoint string = storage.properties.primaryEndpoints.blob
output queueEndpoint string = storage.properties.primaryEndpoints.queue
