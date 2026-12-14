package azure

# PG009: no wildcard custom roles and no Owner, Contributor or User Access Administrator grants.

# Built-in role IDs that grant everything, or the right to grant anything.
broad_roles := {
	"8e3af657-a8ff-443c-a75c-2fe8c4bcb635": "Owner",
	"b24988ac-6180-42a0-ab88-20f7382dd24c": "Contributor",
	"18d7d88d-d35e-4fb5-a5c3-7773c20a72d9": "User Access Administrator",
}

deny contains msg if {
	some r in resources_of("Microsoft.Authorization/roleDefinitions")
	some permission in object.get(props(r), "permissions", [])
	some field in ["actions", "dataActions"]
	some action in object.get(permission, field, [])
	action == "*"
	msg := sprintf("PG009: %s grants the wildcard %s \"*\"", [label(r), field])
}

deny contains msg if {
	some r in resources_of("Microsoft.Authorization/roleAssignments")
	role_id := lower(props(r).roleDefinitionId)
	some id, name in broad_roles
	contains(role_id, id)
	msg := sprintf("PG009: %s assigns the built-in %s role", [label(r), name])
}
