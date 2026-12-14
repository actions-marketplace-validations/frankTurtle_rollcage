package workflows

# GitHub workflow jobs, keyed by job ID. Azure Pipelines YAML lists jobs as an array, and other
# YAML can have a jobs key too, so only a mapping counts as a GitHub workflow.
gh_jobs := input.jobs if is_object(input.jobs)

gh_jobs := {} if not is_object(input.jobs)
