#!/usr/bin/env bash
# Create the unprivileged user the agent's checks run as, and let it work in the checkout.
#
#   isolate-checks.sh <user> <checkout>
#
# Run by the software-factory action (command: isolate) before the agent step, as the runner user,
# which has passwordless sudo on GitHub-hosted runners. The new user has no sudo, is in no group
# but its own (so not docker), and gets its own HOME and TMPDIR. It can traverse, not list, the
# directories above the checkout, and read and write inside it; default ACLs keep files that
# either user creates later usable by both. A process under its uid cannot read the runner user's
# processes: not their memory, not /proc/<pid>/environ. Prints the user name.
set -euo pipefail

user="${1:?user name}"
root="$(realpath "${2:?checkout}")"
me="$(id -un)"
[[ "$user" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || { echo "not a user name: $user" >&2; exit 2; }
[ "$user" != "$me" ] || { echo "the check user must not be $me" >&2; exit 2; }
command -v setfacl > /dev/null || { echo "setfacl is missing (package acl)" >&2; exit 1; }

id "$user" > /dev/null 2>&1 || sudo useradd --create-home --user-group --shell /usr/sbin/nologin "$user"
home="$(getent passwd "$user" | cut -d: -f6)"
sudo install -d -o "$user" -g "$user" -m 700 "$home/tmp"

d="$(dirname "$root")"
while [ "$d" != / ]; do
  sudo setfacl -m "u:$user:x" "$d"
  d="$(dirname "$d")"
done
sudo setfacl -R -P -m "u:$user:rwX,u:$me:rwX" "$root"
sudo find "$root" -type d -exec setfacl -d -m "u:$user:rwX,u:$me:rwX" {} +

# Checks that call git would otherwise refuse a checkout owned by another user.
sudo -n -u "$user" -- env -i HOME="$home" PATH="$PATH" git config --global --add safe.directory "$root"

# Fail closed if the user can escalate.
if sudo -n -u "$user" -- sudo -n true 2> /dev/null; then
  echo "$user can use sudo; refusing to run checks as it" >&2
  exit 1
fi
echo "$user"
