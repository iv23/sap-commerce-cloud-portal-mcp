# Compatibility entry point. No credentials are exported.
(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && node scripts/keyring-setup.js)
