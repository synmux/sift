# Release Sift

Pushing a version tag builds Sift for every system and gathers the packages into a draft release. Nobody can download a draft until you publish it.

## Set up signing

macOS packages need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. Create these once, then add them as [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets).

| Secret                     | What it holds                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `MAC_CERTIFICATE`          | A **Developer ID Application** certificate and its key, exported as `.p12`, in Base64 |
| `MAC_CERTIFICATE_PASSWORD` | The password you gave the `.p12` file                                                 |
| `APPLE_API_KEY`            | The text of an App Store Connect API key, which is a `.p8` file                       |
| `APPLE_API_KEY_ID`         | The key's ID                                                                          |
| `APPLE_API_ISSUER`         | The issuer ID shown above the list of keys                                            |

Without them, the macOS build fails. It never falls back to an unsigned package.

Windows packages are unsigned, and Linux packages don't need a signature.

## Publish a version

1. Set `version` in `package.json` and commit the change.
2. Tag that commit with the same version, and push the tag:

   ```fish
   git tag v1.2.0
   git push origin v1.2.0
   ```

3. Wait for the **Release** workflow. It creates the draft only if the tag matches, the type check and unit tests pass, and Sift starts on all three systems. It doesn't run the end-to-end tests, so check that CI passed on the commit. It also doesn't start the packages for the other architecture, such as Intel Macs.
4. Install the draft's packages and try them.
5. Publish the release on GitHub. Installed copies find it within a day.

Before the first release, remove the note in `README.md` that says there is nothing to download.

Updates work only while the repository is public. Sift can't read releases from a private one.

## Ship a shared Google client

Until Google verifies a shared client, everyone brings their own. After verification, save the client's JSON file as `build/oauth-client.json` before you package Sift. The sign-in screen then offers one-click sign-in.

Git ignores that file. Google's policy doesn't allow client credentials in a public repository, so add it during the build from a secret. The release workflow doesn't do this yet.
