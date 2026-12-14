#!/usr/bin/env bash
# Installs one pinned scanner for the Azure Pipelines templates and prints the directory it is in.
#   install-tool.sh gitleaks|syft|grype|conftest|cosign|bicep DEST_DIR
# Versions and SHA-256 digests are pinned here, so a changed release asset fails the install
# instead of running. Supports Linux and macOS on x86_64 and arm64 (hosted and self-hosted agents).
set -euo pipefail

tool="${1:?usage: install-tool.sh TOOL DEST_DIR}"
dest="${2:?usage: install-tool.sh TOOL DEST_DIR}"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "unsupported OS: $(uname -s)" >&2; exit 2 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "unsupported CPU: $(uname -m)" >&2; exit 2 ;;
esac

# Each release names its platforms differently.
case "$tool" in
  gitleaks)
    version=8.30.1
    asset="gitleaks_${version}_${os}_${arch/amd64/x64}.tar.gz"
    url="https://github.com/gitleaks/gitleaks/releases/download/v${version}/${asset}" ;;
  syft | grype)
    version=$([ "$tool" = syft ] && echo 1.57.2 || echo 0.122.1)
    asset="${tool}_${version}_${os}_${arch}.tar.gz"
    url="https://github.com/anchore/${tool}/releases/download/v${version}/${asset}" ;;
  conftest)
    version=0.71.1
    cos=$([ "$os" = linux ] && echo Linux || echo Darwin)
    asset="conftest_${version}_${cos}_${arch/amd64/x86_64}.tar.gz"
    url="https://github.com/open-policy-agent/conftest/releases/download/v${version}/${asset}" ;;
  cosign)
    version=3.1.6
    asset="cosign-${os}-${arch}"
    url="https://github.com/sigstore/cosign/releases/download/v${version}/${asset}" ;;
  bicep)
    version=0.49.2
    asset="bicep-${os/darwin/osx}-${arch/amd64/x64}"
    url="https://github.com/Azure/bicep/releases/download/v${version}/${asset}" ;;
  *) echo "unknown tool: $tool" >&2; exit 2 ;;
esac

digest() {
  case "$1" in
    conftest_0.71.1_Darwin_arm64.tar.gz) echo e1cc50d2590b6c5e3da6912666a71264bae82d60bdd62d7ae2b99971ccc8eedd ;;
    conftest_0.71.1_Darwin_x86_64.tar.gz) echo a309853b5763c18486768157442d440248ee683b20a2aa1f6b28214e818bd780 ;;
    conftest_0.71.1_Linux_arm64.tar.gz) echo 218c682e110ae7e826dc14a746a6f9b43eb782643dbe730b771fd305634e3f47 ;;
    conftest_0.71.1_Linux_x86_64.tar.gz) echo c3f6b2a753bd56e377a1e51a95ae3e057f926f2e9139f7d5b5dfbbaf810f7985 ;;
    cosign-darwin-amd64) echo a91eebd5824c1d40a2f3fb730a65f470ec0acf99e5c63dc7b79c322eeb9b5549 ;;
    cosign-darwin-arm64) echo 0ce6045c42e9f21427b3a8b70d54b130ca35cdd88a38358cc303fc6fec7366ba ;;
    cosign-linux-amd64) echo 318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6 ;;
    cosign-linux-arm64) echo bbb2ebc765f483cf9fac42da8763dddc2b55b350ee12ea0c44a520a6d6d52334 ;;
    gitleaks_8.30.1_darwin_arm64.tar.gz) echo b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    gitleaks_8.30.1_darwin_x64.tar.gz) echo dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
    gitleaks_8.30.1_linux_arm64.tar.gz) echo e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
    gitleaks_8.30.1_linux_x64.tar.gz) echo 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    grype_0.122.1_darwin_amd64.tar.gz) echo 8063aef11b52e6da342068aa6980e92f40b28849eff990c8375a0a8e6b6dfbc5 ;;
    grype_0.122.1_darwin_arm64.tar.gz) echo 8bbb3c01695d1e954875cf9f7403c5d3cdb652caf763867955fad520e3cd6c00 ;;
    grype_0.122.1_linux_amd64.tar.gz) echo f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538 ;;
    grype_0.122.1_linux_arm64.tar.gz) echo 819e5be3d9516432fedb7b6b56df7306c3a16607606dfc05826eefbb00e471da ;;
    syft_1.57.2_darwin_amd64.tar.gz) echo 73c6100bc43fbcc1c99aed3428d859c6289c4076be7e296dde7e427324c15908 ;;
    syft_1.57.2_darwin_arm64.tar.gz) echo 38afbcc03a9d9afac2d7572432fd2c435e051e03930582ea90f4710ffb515224 ;;
    syft_1.57.2_linux_amd64.tar.gz) echo ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b ;;
    syft_1.57.2_linux_arm64.tar.gz) echo 8efe605309c98798e1ee0cffdcf8c05ca26819b4cd44c0b03650f1e963e9bdb6 ;;
    bicep-linux-x64) echo 0ab9de90c2493f206f8281bae74f9ee2d5ed3605548dab1adf41fef185e1f7c5 ;;
    bicep-linux-arm64) echo 48d8f152bd78c8848a41a07ac2d12b573306d9329fc961a85354a98a95cc275e ;;
    bicep-osx-x64) echo 1403cd4b17178c40ee87a40222ce318a31a2b95db7bbcd964c03780cad89dc5e ;;
    bicep-osx-arm64) echo 8ae74a6cf9cbba0cb220c40cf0e955f98d59df950afab07c21b7bcb78c9c5d68 ;;
    *) echo "no pinned digest for $1" >&2; return 1 ;;
  esac
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

want="$(digest "$asset")"
mkdir -p "$dest"
if [ -x "$dest/$tool" ]; then echo "$dest"; exit 0; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/$asset" "$url"
got="$(sha256 "$tmp/$asset")"
if [ "$got" != "$want" ]; then
  echo "checksum mismatch for $asset: got $got, want $want" >&2
  exit 1
fi
if [ "$tool" = cosign ] || [ "$tool" = bicep ]; then
  install -m 0755 "$tmp/$asset" "$dest/$tool"
else
  tar -xzf "$tmp/$asset" -C "$tmp" "$tool"
  install -m 0755 "$tmp/$tool" "$dest/$tool"
fi
echo "$dest"
