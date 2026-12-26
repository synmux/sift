# Download a build from CI

Every **CI** run that passes keeps the apps it built, so you can try a pull request or the latest `main` without a release.

1. Open the [list of CI runs](https://github.com/synmux/sift/actions/workflows/ci.yml) and select one.
2. Scroll down to **Artifacts**.
3. Select the file for your system. You must be signed in to GitHub.

| System                       | File                                   | What it is                            |
| ---------------------------- | -------------------------------------- | ------------------------------------- |
| macOS, Apple silicon         | `Sift-<version>-mac-arm64.dmg`         | A disk image with `Sift.app`          |
| macOS, Intel                 | `Sift-<version>-mac-x64.dmg`           | A disk image with `Sift.app`          |
| Windows, Intel, AMD, and ARM | `Sift-<version>-windows-setup.exe`     | An installer that suits either        |
| Linux, Intel and AMD         | `Sift-<version>-linux-x86_64.AppImage` | The whole app in one file you can run |
| Linux, ARM                   | `Sift-<version>-linux-arm64.AppImage`  | The whole app in one file you can run |

GitHub deletes each file after 90 days, which is the longest it allows for a public repository. [Releases](releasing.md) don't expire.

The file names carry the version, not the commit, so builds of different commits look the same once you have downloaded them.

A pull request's build runs that pull request's code. Read the change before you run a build of someone else's.

## Open an unsigned build

These builds aren't signed by a known developer, so macOS and Windows warn you about them. They use the same settings and sign-in as any other Sift on your computer. They can't update themselves to a release on macOS, so replace them with one yourself.

### macOS

1. Open the file and drag **Sift** into **Applications**.
2. Open Sift from **Applications**. macOS refuses, because Apple hasn't checked it.
3. Within an hour, open **System Settings**, then **Privacy & Security**. Beside the message about Sift, select **Open Anyway**.

Or remove the mark that macOS puts on downloads, which skips that check:

```sh
xattr -dr com.apple.quarantine /Applications/Sift.app
```

### Windows

Run the installer. If SmartScreen stops it, select **More info**, then **Run anyway**. It replaces a Sift that you already have installed.

### Linux

Browsers don't keep the permission to run a file, so add it. For Intel and AMD:

```sh
chmod +x Sift-*-linux-x86_64.AppImage
./Sift-*-linux-x86_64.AppImage
```

For ARM:

```sh
chmod +x Sift-*-linux-arm64.AppImage
./Sift-*-linux-arm64.AppImage
```
