package azure

# PG007: storage accounts allow no anonymous access, HTTPS only, TLS 1.2 or newer.

storage := resources_of("Microsoft.Storage/storageAccounts")

# Older API versions default allowBlobPublicAccess to true, so it must be set to false.
deny contains msg if {
	some r in storage
	object.get(props(r), "allowBlobPublicAccess", true) != false
	msg := sprintf("PG007: %s does not set allowBlobPublicAccess to false", [label(r)])
}

deny contains msg if {
	some r in storage
	props(r).supportsHttpsTrafficOnly == false
	msg := sprintf("PG007: %s accepts plain HTTP (supportsHttpsTrafficOnly is false)", [label(r)])
}

deny contains msg if {
	some r in storage
	tls := object.get(props(r), "minimumTlsVersion", "missing")
	not tls in {"TLS1_2", "TLS1_3"}
	msg := sprintf("PG007: %s allows TLS below 1.2 (minimumTlsVersion is %v)", [label(r), tls])
}
