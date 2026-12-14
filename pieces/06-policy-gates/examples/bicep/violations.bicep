// Deliberately unsafe Azure resources: each one breaks a Rollcage policy (PG007-PG009).
// `policy-gates check examples/bicep/violations.bicep` must fail.
param location string = resourceGroup().location
param principalId string

// PG007: anonymous blob access allowed, and plain HTTP with TLS 1.0 accepted.
resource logs 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'rclogs${uniqueString(resourceGroup().id)}'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: true
    supportsHttpsTrafficOnly: false
    minimumTlsVersion: 'TLS1_0'
  }
}

// PG008: secrets can be purged for good, and the vault is open to every network.
resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'rc-kv-${uniqueString(resourceGroup().id)}'
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enablePurgeProtection: false
    publicNetworkAccess: 'Enabled'
  }
}

// PG009: a custom role that can do anything, and Owner handed to a principal.
resource anything 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'anything')
  properties: {
    roleName: 'Rollcage demo: anything'
    assignableScopes: [resourceGroup().id]
    permissions: [{ actions: ['*'], notActions: [] }]
  }
}

resource ownerAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, principalId, 'owner')
  properties: {
    principalId: principalId
    roleDefinitionId: subscriptionResourceId(
      'Microsoft.Authorization/roleDefinitions',
      '8e3af657-a8ff-443c-a75c-2fe8c4bcb635'
    )
  }
}
