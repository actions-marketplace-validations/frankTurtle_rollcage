// A finding inside a module must still fail: modules compile to nested deployments.
module storage 'modules/storage.bicep' = {
  name: 'storage'
}
