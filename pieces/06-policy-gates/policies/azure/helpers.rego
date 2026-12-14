package azure

# Rules for Azure Resource Manager templates, which is what `bicep build` produces. The input is a
# compiled template: Rollcage compiles each .bicep file before conftest runs.

is_template if contains(object.get(input, "$schema", ""), "deploymentTemplate.json")

# Templates with languageVersion 2.0 keep resources in an object keyed by symbolic name.
listed(resources) := resources if is_array(resources)

listed(resources) := [r | some r in resources] if is_object(resources)

# Every resource, including those inside modules (nested Microsoft.Resources/deployments).
all_resources contains r if {
	is_template
	walk(input, [path, r])
	is_object(r)
	is_string(r.type)
	is_string(r.apiVersion)
	path[count(path) - 2] == "resources"
}

all_resources contains r if {
	is_template
	walk(input, [path, resources])
	path[count(path) - 1] == "resources"
	is_object(resources)
	some r in listed(resources)
	is_string(r.type)
}

resources_of(type) := {r |
	some r in all_resources
	lower(r.type) == lower(type)
}

# A readable name: Bicep compiles names to expressions such as [format('x{0}', ...)].
label(r) := sprintf("%s %s", [r.type, r.name])

props(r) := object.get(r, "properties", {})
