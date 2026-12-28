# Pinned client release signing keys

`client-release-keys.json` is the helper's local trust root. It must contain the public
Ed25519 key(s) used by the client release workflow; private keys never belong in this
repository or on a device. The file format is shared with the cloud catalog verifier:

```json
{
  "schemaVersion": 1,
  "keys": [
    {
      "keyId": "client-release-1",
      "algorithm": "ed25519",
      "publicKey": "<base64 of the raw 32-byte Ed25519 public key>"
    }
  ]
}
```

The checked-in file pins the official public key(s) for this release line. Keep the same
keyIds in the cloud gateway trust root and in the device helper's local copy; multiple
keyIds support rotation. Private keys never belong in this repository or on a device. A
device helper reads its local pinned copy via `trustedKeysFile` and never downloads trust
material from the cloud.
