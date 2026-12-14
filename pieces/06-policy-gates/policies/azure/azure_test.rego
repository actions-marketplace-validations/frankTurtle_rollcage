package azure

template(resources) := {
	"$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
	"resources": resources,
}

res(type, properties) := {"type": type, "apiVersion": "2023-05-01", "name": "x", "properties": properties}

ids(denials) := {substring(m, 0, 5) | some m in denials}

safe_storage := res("Microsoft.Storage/storageAccounts", {
	"allowBlobPublicAccess": false,
	"supportsHttpsTrafficOnly": true,
	"minimumTlsVersion": "TLS1_2",
})

test_only_arm_templates_are_checked if {
	count(deny) == 0 with input as {"resources": [res("Microsoft.Storage/storageAccounts", {})]}
}

test_pg007_safe_storage_passes if {
	count(deny) == 0 with input as template([safe_storage])
}

test_pg007_missing_public_access_flag_fails if {
	r := res("Microsoft.Storage/storageAccounts", {"minimumTlsVersion": "TLS1_2"})
	denials := deny with input as template([r])
	count(denials) == 1
	ids(denials) == {"PG007"}
}

test_pg007_old_tls_and_http_fail if {
	r := res("Microsoft.Storage/storageAccounts", {
		"allowBlobPublicAccess": false,
		"supportsHttpsTrafficOnly": false,
		"minimumTlsVersion": "TLS1_1",
	})
	count(deny) == 2 with input as template([r])
}

test_pg007_found_inside_a_module if {
	inner := template([res("Microsoft.Storage/storageAccounts", {"allowBlobPublicAccess": true, "minimumTlsVersion": "TLS1_2"})])
	module := res("Microsoft.Resources/deployments", {"template": inner})
	ids(deny) == {"PG007"} with input as template([module])
}

test_symbolic_name_resources_are_checked if {
	input_ := {
		"$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
		"languageVersion": "2.0",
		"resources": {"logs": res("Microsoft.Storage/storageAccounts", {"allowBlobPublicAccess": true, "minimumTlsVersion": "TLS1_2"})},
	}
	ids(deny) == {"PG007"} with input as input_
}

test_pg008_vault_without_purge_protection_fails if {
	r := res("Microsoft.KeyVault/vaults", {"enablePurgeProtection": false, "publicNetworkAccess": "Disabled"})
	denials := deny with input as template([r])
	count(denials) == 1
	ids(denials) == {"PG008"}
}

test_pg008_public_vault_with_deny_acl_passes if {
	r := res("Microsoft.KeyVault/vaults", {"enablePurgeProtection": true, "networkAcls": {"defaultAction": "Deny"}})
	count(deny) == 0 with input as template([r])
}

test_pg009_wildcard_role_and_owner_fail if {
	role := res("Microsoft.Authorization/roleDefinitions", {"permissions": [{"actions": ["*"]}]})
	owner := res("Microsoft.Authorization/roleAssignments", {"roleDefinitionId": "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '8e3af657-a8ff-443c-a75c-2fe8c4bcb635')]"})
	denials := deny with input as template([role, owner])
	count(denials) == 2
	ids(denials) == {"PG009"}
}

test_pg009_narrow_role_passes if {
	reader := res("Microsoft.Authorization/roleAssignments", {"roleDefinitionId": "[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1')]"})
	count(deny) == 0 with input as template([reader])
}
