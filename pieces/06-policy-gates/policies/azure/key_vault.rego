package azure

# PG008: Key Vaults keep deleted secrets recoverable and are not open to every network.

vaults := resources_of("Microsoft.KeyVault/vaults")

deny contains msg if {
	some r in vaults
	object.get(props(r), "enablePurgeProtection", false) != true
	msg := sprintf("PG008: %s does not set enablePurgeProtection to true", [label(r)])
}

deny contains msg if {
	some r in vaults
	props(r).enableSoftDelete == false
	msg := sprintf("PG008: %s turns soft delete off", [label(r)])
}

# Public access is allowed only when a network ACL denies by default.
deny contains msg if {
	some r in vaults
	lower(object.get(props(r), "publicNetworkAccess", "Enabled")) != "disabled"
	lower(object.get(object.get(props(r), "networkAcls", {}), "defaultAction", "Allow")) != "deny"
	msg := sprintf("PG008: %s is reachable from every network (disable public access or set networkAcls.defaultAction to Deny)", [label(r)])
}
