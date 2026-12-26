# Release Sift

Pushing a version tag builds Sift for every system and gathers the packages into a draft release. Nobody can download a draft until you publish it.

## Set up signing

macOS packages need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. You do this once.

1. In the repository's **Settings**, select **Environments**, and create one called `release`. The release workflow takes its secrets from there.
2. Under **Deployment branches and tags**, allow only the branch `main` and the tag `v*`. Otherwise a workflow on any branch could read the secrets.
3. Under **Required reviewers**, add yourself. The workflow then waits for your approval each time, even if somebody else pushes a tag.
4. Add these secrets to the environment, not to the repository. If they are already in the repository's own secrets, delete them there, because a workflow on any branch can read those:

   | Secret                     | What it holds                                                                         |
   | -------------------------- | ------------------------------------------------------------------------------------- |
   | `MAC_CERTIFICATE`          | A **Developer ID Application** certificate and its key, exported as `.p12`, in Base64 |
   | `MAC_CERTIFICATE_PASSWORD` | The password you gave the `.p12` file                                                 |
   | `APPLE_API_KEY`            | The text of an App Store Connect API key, which is a `.p8` file                       |
   | `APPLE_API_KEY_ID`         | The key's ID                                                                          |
   | `APPLE_API_ISSUER`         | The issuer ID shown above the list of keys                                            |

   The API key must be a **Team Key**, because an individual one has no issuer. Give it the **Developer** role.

5. In the repository's **Settings**, under **Releases**, select **Enable release immutability**. Nobody can then replace the files of a published release.

To add the secrets from a terminal on a Mac, without showing them:

```sh
base64 -i certificate.p12 | gh secret set MAC_CERTIFICATE --repo synmux/sift --env release
gh secret set MAC_CERTIFICATE_PASSWORD --repo synmux/sift --env release
gh secret set APPLE_API_KEY --repo synmux/sift --env release < AuthKey.p8
gh secret set APPLE_API_KEY_ID --repo synmux/sift --env release
gh secret set APPLE_API_ISSUER --repo synmux/sift --env release
```

The commands that aren't given a file ask for the value.

Without these secrets, the macOS build fails at its first step and names the ones it needs. It never falls back to an unsigned package.

Windows packages are unsigned, and Linux packages don't need a signature. Sift therefore installs its own updates only on macOS. On Windows and Linux, it tells people that there is a new version.

## Rehearse

To try everything but the release, open the [Release workflow](https://github.com/synmux/sift/actions/workflows/release.yml), select **Run workflow**, and leave the branch as `main`. It builds, signs, and checks the same packages, and never makes a release.

The packages are under **Artifacts** in the finished run. `packages-macOS` holds the signed app, so you can check that macOS opens it without a warning. Rehearse before the first release, and after you change a certificate or key.

## Publish a version

1. Set `version` in `package.json`.
2. Write the release notes in `docs/release-notes/`, in a file named after the tag, such as `v1.2.0.md`. Without one, GitHub lists the pull requests instead.
3. Commit both to `main`, and wait for CI to pass.
4. Tag that commit with the same version, and push the tag:

   ```sh
   git tag v1.2.0
   git push origin v1.2.0
   ```

5. Wait for the **Release** workflow. It creates the draft only if the tag matches, every test passes, and Sift starts on all three systems. On Windows and Linux, it also installs the packages and starts what they installed. It doesn't start the packages for the other architecture, such as Intel Macs.
6. Install the draft's packages and try them.
7. Publish the release on GitHub. Installed copies find it within a day.

Updates work only while the repository is public. Sift can't read releases from a private one.

## Before the first release

- Move Electron from its beta to `46.0.0`, which is [due on 5 January 2027](https://releases.electronjs.org/schedule).
- Try the Windows installer and a Linux package with a real Gmail account.
- Read `docs/release-notes/v1.0.0.md`, and correct anything that has changed since.
- Remove the note in `README.md` that says there is nothing to download.

`package.json` already says `1.0.0`. Then delete this section.

## Ship a shared Google client

Until Google verifies a shared client, everyone brings their own. After verification, save the client's JSON file as `build/oauth-client.json` before you package Sift. The sign-in screen then offers one-click sign-in.

Git ignores that file. Google's policy doesn't allow client credentials in a public repository, so add it during the build from a secret. The release workflow doesn't do this yet.
